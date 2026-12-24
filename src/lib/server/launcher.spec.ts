import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Changing one version for another, with real processes and pretend versions.
 *
 * The part of an update that has to work when everything else does not, so what is
 * tried here is mostly what can go wrong.
 */
let dir: string;
let port: number;
let launcher: ChildProcess | undefined;
let output = '';

/** A server that says its version, "converts" the database, and can ask to switch. */
const SERVER = (version: string, trouble = '') => `
	const { appendFileSync } = require('node:fs');
	const { createServer } = require('node:http');
	appendFileSync(process.env.DATA_DIR + '/vitrine.db', ' ${version}');
	${trouble}
	createServer((request, response) => {
		const to = new URL(request.url, 'http://a').searchParams.get('switch');
		if (to) process.send({ type: 'switch', version: to });
		response.end('${version}');
	}).listen(process.env.PORT, '127.0.0.1');
	process.on('SIGTERM', () => process.exit(0));
`;

function put(at: string, version: string, trouble?: string) {
	mkdirSync(join(at, 'build'), { recursive: true });
	writeFileSync(join(at, 'package.json'), JSON.stringify({ version }));
	writeFileSync(join(at, 'build/index.js'), SERVER(version, trouble));
}
const download = (version: string, trouble?: string) =>
	put(join(dir, 'data/versions', version), version, trouble);

function launch() {
	output = '';
	launcher = spawn(process.execPath, ['launcher.js'], {
		cwd: dir,
		env: {
			...process.env,
			DATA_DIR: './data',
			DATABASE_URL: '',
			PORT: String(port),
			HOST: '',
			VITRINE_START_TIMEOUT_MS: '3000'
		}
	});
	for (const stream of [launcher.stdout, launcher.stderr]) {
		stream!.on('data', (chunk) => (output += chunk));
	}
}
const ended = () =>
	new Promise<number | null>((resolve) => {
		if (launcher!.exitCode !== null) resolve(launcher!.exitCode);
		else launcher!.once('exit', resolve);
	});

const ask = async (query = '') =>
	(await fetch(`http://127.0.0.1:${port}/${query}`, { headers: { connection: 'close' } })).text();
const running = (version: string) =>
	vi.waitFor(async () => expect(await ask()).toBe(version), { timeout: 8000, interval: 50 });
const said = (words: string | RegExp) =>
	vi.waitFor(() => expect(output).toMatch(words), { timeout: 8000, interval: 50 });

const database = () => readFileSync(join(dir, 'data/vitrine.db'), 'utf8');
const state = () => JSON.parse(readFileSync(join(dir, 'data/versions/state.json'), 'utf8'));

beforeEach(async () => {
	dir = mkdtempSync(join(tmpdir(), 'vitrine-launcher-'));
	mkdirSync(join(dir, 'data/versions'), { recursive: true });
	writeFileSync(join(dir, 'launcher.js'), readFileSync('launcher.js'));
	writeFileSync(join(dir, 'data/vitrine.db'), 'photographs');
	put(dir, '0.1.0');
	// The pretend ones are not modules, and nothing above them says they are.
	writeFileSync(join(dir, 'package.json'), JSON.stringify({ version: '0.1.0' }));

	const probe = createServer().listen(0, '127.0.0.1');
	await new Promise((resolve) => probe.once('listening', resolve));
	port = (probe.address() as AddressInfo).port;
	await new Promise((resolve) => probe.close(resolve));
});

afterEach(async () => {
	if (launcher && launcher.exitCode === null) {
		launcher.kill('SIGTERM');
		await ended();
	}
	rmSync(dir, { recursive: true, force: true });
});

describe('the launcher', { timeout: 30_000 }, () => {
	it('changes to a newer version, and starts that one from then on', async () => {
		download('0.2.0');
		launch();
		// Unpacked, but nobody has asked for it.
		await running('0.1.0');
		await ask('?switch=0.2.0');
		await running('0.2.0');
		await said('Now running 0.2.0');
		expect(state()).toEqual({ current: '0.2.0', previous: '0.1.0' });
		expect(readFileSync(join(dir, 'data/backups/before-0.2.0/vitrine.db'), 'utf8')).toBe(
			'photographs 0.1.0'
		);

		launcher!.kill('SIGTERM');
		expect(await ended()).toBe(0);
		launch();
		await running('0.2.0');
	});

	it.each([
		['stops while starting', 'console.error("no such table"); process.exit(1);', /no such table/],
		['never answers', 'setInterval(() => {}, 1000); return;', /did not answer/]
	])('brings the old one back when the new one %s', async (_, trouble, reason) => {
		// `return` needs a function around it, which a CommonJS module has.
		download('0.2.0', trouble);
		launch();
		await running('0.1.0');
		await ask('?switch=0.2.0');
		await said('is coming back');
		await running('0.1.0');

		// What the new one did to the database is undone.
		expect(database()).toBe('photographs 0.1.0 0.1.0');
		expect(state().current).toBeUndefined();
		expect(state().failed).toMatchObject({ version: '0.2.0' });
		expect(state().failed.reason).toMatch(reason);

		launcher!.kill('SIGTERM');
		expect(await ended()).toBe(0);
		launch();
		await running('0.1.0');
	});

	it('undoes a change that the power went out in the middle of', async () => {
		download('0.2.0');
		const backup = join(dir, 'data/backups/before-0.2.0');
		mkdirSync(backup, { recursive: true });
		writeFileSync(join(backup, 'vitrine.db'), 'photographs');
		writeFileSync(join(dir, 'data/vitrine.db'), 'half converted');
		writeFileSync(join(dir, 'data/vitrine.db-wal'), 'and this');
		writeFileSync(
			join(dir, 'data/versions/state.json'),
			JSON.stringify({ trying: { version: '0.2.0', backup } })
		);

		launch();
		await running('0.1.0');
		expect(database()).toBe('photographs 0.1.0');
		expect(existsSync(join(dir, 'data/vitrine.db-wal'))).toBe(false);
		expect(state().trying).toBeUndefined();
	});

	it('prefers what was installed once that is newer', async () => {
		download('0.2.0');
		writeFileSync(join(dir, 'data/versions/state.json'), JSON.stringify({ current: '0.2.0' }));
		put(dir, '0.10.0');
		launch();
		await running('0.10.0');
	});

	it('leaves a crash to whatever started it', async () => {
		put(dir, '0.1.0', 'setTimeout(() => process.exit(3), 500);');
		launch();
		expect(await ended()).toBe(3);
	});

	it('will not go looking outside its own versions', async () => {
		launch();
		await running('0.1.0');
		await ask('?switch=../../elsewhere');
		await said('There is no version');
		await running('0.1.0');
	});
});
