import { promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';
import { Config } from '../src/config';
import { Benchmark } from '../src/extract';
import { buildComment, writeBenchmark } from '../src/write';
import { leavePRComment } from '../src/comment/leavePRComment';
import * as core from '@actions/core';

jest.mock('../src/comment/leavePRComment', () => ({ leavePRComment: jest.fn() }));
jest.mock('@actions/github', () => ({
    context: {
        repo: { owner: 'owner', repo: 'repo' },
        payload: { repository: { html_url: 'https://github.com/owner/repo' }, pull_request: { number: 42 } },
        workflow: 'benchmark',
    },
}));

const current: Benchmark = {
    commit: { id: 'current', author: {}, committer: {}, message: '', url: '' },
    date: 0,
    tool: 'customSmallerIsBetter',
    benches: [
        { name: 'existing', value: 20, unit: 'ms' },
        { name: 'new', value: 5, unit: 'ms' },
    ],
};

describe('reporting without previous results', () => {
    it('renders the current values and marks the missing baseline', () => {
        const comment = buildComment('Suite', current, null);
        expect(comment).toContain('Previous: no previous results');
        expect(comment).toContain('| `existing` | `20 ms` | — | — |');
        expect(comment).toContain('| `new` | `5 ms` | — | — |');
    });

    it('compares matching benchmarks and shows new benchmarks in the same table', () => {
        const previous: Benchmark = {
            ...current,
            commit: { ...current.commit, id: 'previous' },
            benches: [{ name: 'existing', value: 10, unit: 'ms' }],
        };
        const comment = buildComment('Suite', current, previous);
        expect(comment).toContain('Previous: previous');
        expect(comment).toContain('| `existing` | `20 ms` | `10 ms` | `2` |');
        expect(comment).toContain('| `new` | `5 ms` | — | — |');
    });

    it('sends a PR comment and job summary on a first run without raising an alert', async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'benchmark-first-run-'));
        jest.mocked(leavePRComment)
            .mockClear()
            .mockResolvedValue({ data: { html_url: 'https://example.test/comment' } } as never);
        const summaryAdd = jest.spyOn(core.summary, 'addRaw');
        const summaryWrite = jest.spyOn(core.summary, 'write').mockResolvedValue(core.summary);
        const config: Config = {
            name: 'Suite',
            tool: current.tool,
            outputFilePath: '',
            ghPagesBranch: '',
            ghRepository: undefined,
            benchmarkDataDirPath: '',
            githubToken: 'token',
            autoPush: false,
            skipFetchGhPages: false,
            commentAlways: true,
            summaryAlways: true,
            saveDataFile: false,
            commentOnAlert: true,
            alertThreshold: 0,
            failOnAlert: true,
            alertCommentCcUsers: [],
            externalDataJsonPath: path.join(dir, 'missing.json'),
            maxItemsInChart: null,
            failThreshold: 0,
            ref: undefined,
        };
        try {
            await writeBenchmark(current, config);
            expect(leavePRComment).toHaveBeenCalledTimes(2);
            expect(leavePRComment).toHaveBeenNthCalledWith(
                1,
                'owner',
                'repo',
                42,
                expect.stringContaining('| `new` | `5 ms` | — | — |'),
                'Suite Summary',
                'token',
            );
            expect(leavePRComment).toHaveBeenNthCalledWith(
                2,
                'owner',
                'repo',
                42,
                expect.stringContaining('### New benchmarks (no previous result):'),
                'Suite Alert',
                'token',
            );
            expect(summaryAdd).toHaveBeenCalledWith(expect.stringContaining('Previous: no previous results'));
            expect(summaryWrite).toHaveBeenCalledTimes(1);
        } finally {
            summaryAdd.mockRestore();
            summaryWrite.mockRestore();
            await fs.rmdir(dir);
        }
    });

    it('reports first-run benchmarks through comment-on-alert without failing', async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'benchmark-alert-first-run-'));
        const comment = jest.mocked(leavePRComment);
        comment.mockClear().mockResolvedValue({ data: { html_url: 'https://example.test/comment' } } as never);
        const config: Config = {
            name: 'Suite',
            tool: current.tool,
            outputFilePath: '',
            ghPagesBranch: '',
            ghRepository: undefined,
            benchmarkDataDirPath: '',
            githubToken: 'token',
            autoPush: false,
            skipFetchGhPages: false,
            commentAlways: false,
            summaryAlways: false,
            saveDataFile: false,
            commentOnAlert: true,
            alertThreshold: 2,
            failOnAlert: true,
            alertCommentCcUsers: [],
            externalDataJsonPath: path.join(dir, 'missing.json'),
            maxItemsInChart: null,
            failThreshold: 2,
            ref: undefined,
        };
        try {
            await expect(writeBenchmark(current, config)).resolves.toBeUndefined();
            expect(comment).toHaveBeenCalledTimes(1);
            expect(comment.mock.calls[0][3]).toContain('Previous commit: no previous results');
            expect(comment.mock.calls[0][3]).toContain('### New benchmarks (no previous result):');
            expect(comment.mock.calls[0][3]).toContain('| `new` | `5 ms` | — | — |');
            expect(comment.mock.calls[0][3]).not.toContain('regressions');
        } finally {
            await fs.rmdir(dir);
        }
    });

    it('shows new benchmarks alongside regressions without changing failure thresholds', async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'benchmark-alert-mixed-'));
        const dataPath = path.join(dir, 'data.json');
        const previous: Benchmark = {
            ...current,
            commit: { ...current.commit, id: 'previous' },
            benches: [{ name: 'existing', value: 10, unit: 'ms' }],
        };
        await fs.writeFile(dataPath, JSON.stringify({ lastUpdate: 0, repoUrl: '', entries: { Suite: [previous] } }));
        const comment = jest.mocked(leavePRComment);
        comment.mockClear().mockResolvedValue({ data: { html_url: 'https://example.test/comment' } } as never);
        const mixed: Benchmark = {
            ...current,
            benches: [
                { name: 'existing', value: 25, unit: 'ms' },
                { name: 'new', value: 5, unit: 'ms' },
            ],
        };
        const config: Config = {
            name: 'Suite',
            tool: current.tool,
            outputFilePath: '',
            ghPagesBranch: '',
            ghRepository: undefined,
            benchmarkDataDirPath: '',
            githubToken: 'token',
            autoPush: false,
            skipFetchGhPages: false,
            commentAlways: false,
            summaryAlways: false,
            saveDataFile: false,
            commentOnAlert: true,
            alertThreshold: 2,
            failOnAlert: true,
            alertCommentCcUsers: [],
            externalDataJsonPath: dataPath,
            maxItemsInChart: null,
            failThreshold: 3,
            ref: undefined,
        };
        try {
            await expect(writeBenchmark(mixed, config)).resolves.toBeUndefined();
            expect(comment).toHaveBeenCalledTimes(1);
            const body = comment.mock.calls[0][3];
            expect(body).toContain('### :snail: The following benchmarks show regressions:');
            expect(body).toContain('| `existing` | `25 ms` | `10 ms` | `2.5` |');
            expect(body).toContain('### New benchmarks (no previous result):');
            expect(body).toContain('| `new` | `5 ms` | — | — |');
        } finally {
            await fs.unlink(dataPath);
            await fs.rmdir(dir);
        }
    });

    it('does not post an alert comment when there are no new benchmarks or alerts', async () => {
        const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'benchmark-alert-quiet-'));
        const dataPath = path.join(dir, 'data.json');
        const previous: Benchmark = {
            ...current,
            commit: { ...current.commit, id: 'previous' },
            benches: [{ name: 'existing', value: 10, unit: 'ms' }],
        };
        await fs.writeFile(dataPath, JSON.stringify({ lastUpdate: 0, repoUrl: '', entries: { Suite: [previous] } }));
        const comment = jest.mocked(leavePRComment);
        comment.mockClear();
        const unchanged: Benchmark = {
            ...current,
            benches: [{ name: 'existing', value: 20, unit: 'ms' }],
        };
        const config: Config = {
            name: 'Suite',
            tool: current.tool,
            outputFilePath: '',
            ghPagesBranch: '',
            ghRepository: undefined,
            benchmarkDataDirPath: '',
            githubToken: 'token',
            autoPush: false,
            skipFetchGhPages: false,
            commentAlways: false,
            summaryAlways: false,
            saveDataFile: false,
            commentOnAlert: true,
            alertThreshold: 2,
            failOnAlert: true,
            alertCommentCcUsers: [],
            externalDataJsonPath: dataPath,
            maxItemsInChart: null,
            failThreshold: 2,
            ref: undefined,
        };
        try {
            await expect(writeBenchmark(unchanged, config)).resolves.toBeUndefined();
            expect(comment).not.toHaveBeenCalled();
        } finally {
            await fs.unlink(dataPath);
            await fs.rmdir(dir);
        }
    });
});
