#!/usr/bin/env node
/**
 * Starts Vitrine, and changes it for a newer version when asked to.
 *
 *     node launcher.js [build/index.js]
 *
 * A server cannot replace itself: something has to be there while it is not, to
 * notice that the new one does not work and to bring the old one back. That is
 * all this does, and it does it with nothing but Node, because it is the one part
 * that an update does not update.
 *
 * What was installed, by Docker or by hand, is never touched. Newer versions are
 * unpacked beside the photographs, in `DATA_DIR/versions`, because that is the one
 * place every install is certain to be able to write to and to keep. The newest of
 * them is started, or the installed one when that is newer, so pulling a new image
 * goes on working as it always has. Deleting `versions` goes back to it.
 */
import { spawn } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync } from 'node:fs';
import { renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseEnv } from 'node:util';

const HERE = dirname(fileURLToPath(import.meta.url));

// The same rule as the server's own: what is really in the environment wins. Read
// here as well because the server is not always started from this directory.
try {
	for (const [key, value] of Object.entries(parseEnv(readFileSync('.env', 'utf8')))) {
		process.env[key] ??= value;
	}
} catch {
	// There usually is none.
}

const DATA_DIR = resolve(process.env.DATA_DIR || './data');
const VERSIONS = join(DATA_DIR, 'versions');
const BACKUPS = join(DATA_DIR, 'backups');
const STATE = join(VERSIONS, 'state.json');
const DATABASE = (() => {
	const url = process.env.DATABASE_URL || 'vitrine.db';
	return isAbsolute(url) ? url : join(DATA_DIR, url);
})();

/** Long, because the first start of a new version may have a database to convert. */
const START_TIMEOUT_MS = Number(process.env.VITRINE_START_TIMEOUT_MS) || 180_000;
const STOP_TIMEOUT_MS = 15_000;

const VERSION = /^\d+\.\d+\.\d+$/;

/** @typedef {{ version: string, entry: string, cwd: string }} App */
/**
 * @typedef {{
 *   current?: string,
 *   previous?: string,
 *   trying?: { version: string, backup: string },
 *   failed?: { version: string, reason: string, at: string }
 * }} State
 */

const log = (/** @type {string} */ message) => console.log(`[launcher] ${message}`);

// ------------------------------------------------------------------ versions

/** @returns {App} What was installed, as opposed to downloaded. */
function installed() {
	const entry = resolve(process.argv[2] ?? join(HERE, 'build/index.js'));
	return { version: versionIn(HERE), entry, cwd: process.cwd() };
}

function versionIn(/** @type {string} */ dir) {
	try {
		return String(JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version);
	} catch {
		return '0.0.0';
	}
}

/** @returns {App | null} */
function downloaded(/** @type {string | undefined} */ version) {
	if (!version || !VERSION.test(version)) return null;
	const cwd = join(VERSIONS, version);
	const entry = join(cwd, 'build/index.js');
	return existsSync(entry) ? { version, entry, cwd } : null;
}

function newer(/** @type {string} */ a, /** @type {string} */ b) {
	const [x, y] = [a, b].map((v) => v.split('.').map(Number));
	const at = x.findIndex((n, i) => n !== y[i]);
	return at !== -1 && x[at] > y[at];
}

/** @returns {App} */
function newest() {
	const own = installed();
	const other = downloaded(readState().current);
	return other && newer(other.version, own.version) ? other : own;
}

// --------------------------------------------------------------------- state

/** @returns {State} */
function readState() {
	try {
		return JSON.parse(readFileSync(STATE, 'utf8'));
	} catch {
		return {};
	}
}

function writeState(/** @type {State} */ state) {
	mkdirSync(VERSIONS, { recursive: true });
	writeFileSync(`${STATE}.tmp`, JSON.stringify(state, null, '\t'));
	renameSync(`${STATE}.tmp`, STATE);
}

// ------------------------------------------------------------------ database

/** SQLite's own, and what it has yet to write into it. */
const PARTS = ['', '-wal', '-shm'];

/** Copies the database. Only while no server has it open. */
function backUp(/** @type {string} */ version) {
	const to = join(BACKUPS, `before-${version}`);
	rmSync(to, { recursive: true, force: true });
	mkdirSync(to, { recursive: true });
	for (const part of PARTS) {
		if (existsSync(DATABASE + part)) {
			copyFileSync(DATABASE + part, join(to, basename(DATABASE) + part));
		}
	}
	return to;
}

function restore(/** @type {string} */ from) {
	const copy = join(from, basename(DATABASE));
	if (!existsSync(copy)) return;
	for (const part of PARTS) {
		rmSync(DATABASE + part, { force: true });
		if (existsSync(copy + part)) copyFileSync(copy + part, DATABASE + part);
	}
}

/** Keeps the version before this one, and two copies of the database. */
function tidy(/** @type {State} */ { current, previous }) {
	const remove = (/** @type {string} */ path) => rmSync(path, { recursive: true, force: true });
	for (const name of readdirSync(VERSIONS)) {
		if (VERSION.test(name) && name !== current && name !== previous) remove(join(VERSIONS, name));
	}
	readdirSync(BACKUPS)
		.filter((name) => name.startsWith('before-'))
		.map((name) => join(BACKUPS, name))
		.sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)
		.slice(2)
		.forEach(remove);
}

// -------------------------------------------------------------------- server

/**
 * @typedef {{
 *   app: App,
 *   process: import('node:child_process').ChildProcess,
 *   exited: Promise<number>,
 *   done: boolean,
 *   said: string[]
 * }} Server
 */

/** @type {Server} */
let server;
/** While one server is being changed for another, neither stopping is a surprise. */
let changing = false;
/** Asked to stop, by whoever started this. */
let stopping = false;

/** @returns {Server} */
function run(/** @type {App} */ app) {
	const child = spawn(process.execPath, [...process.execArgv, app.entry], {
		cwd: app.cwd,
		env: { ...process.env, DATA_DIR, VITRINE_LAUNCHER: '1' },
		stdio: ['inherit', 'inherit', 'pipe', 'ipc']
	});

	/** @type {Server} */
	const started = {
		app,
		process: child,
		done: false,
		said: [],
		exited: new Promise((resolve) => {
			child.once('error', () => resolve(1));
			child.once('exit', (code) => resolve(code ?? 1));
		})
	};

	// Passed on, and the end of it kept, to be able to say why one did not start.
	child.stderr?.on('data', (/** @type {Buffer} */ chunk) => {
		process.stderr.write(chunk);
		started.said = [...started.said, ...String(chunk).split('\n')].filter(Boolean).slice(-20);
	});
	child.on('message', (/** @type {any} */ message) => {
		if (message?.type === 'switch' && started === server && !changing) {
			void change(String(message.version));
		}
	});
	void started.exited.then((code) => {
		started.done = true;
		if (started !== server || changing) return;
		// Left to whatever watches over this, which knows about restarting things.
		process.exit(stopping ? 0 : code || 1);
	});
	return started;
}

async function stop(/** @type {Server} */ { process: child, exited }) {
	child.kill('SIGTERM');
	const slow = setTimeout(() => child.kill('SIGKILL'), STOP_TIMEOUT_MS);
	await exited;
	clearTimeout(slow);
}

/** Asks for the front page, as a visitor would. */
function answers() {
	const { SOCKET_PATH, PORT = '3000', HOST = '' } = process.env;
	const everywhere = ['', '0.0.0.0', '::'].includes(HOST);
	const where = SOCKET_PATH
		? { socketPath: SOCKET_PATH }
		: { port: Number(PORT), host: everywhere ? '127.0.0.1' : HOST };

	return new Promise((resolve) => {
		const asked = request({ ...where, path: '/', timeout: 10_000 }, (answer) => {
			answer.resume();
			resolve((answer.statusCode ?? 500) < 500);
		});
		asked.on('timeout', () => asked.destroy());
		asked.on('error', () => resolve(false));
		asked.end();
	});
}

/** What it said was wrong, without where in the code that was. */
const lastWords = (/** @type {string[]} */ said) =>
	said
		.filter((line) => !/^\s+(at |\^)|^Node\.js v/.test(line))
		.slice(-3)
		.join(' ');

/** @returns {Promise<string | null>} What is wrong with it, or null once it answers. */
async function problemWith(/** @type {Server} */ started) {
	const deadline = Date.now() + START_TIMEOUT_MS;
	while (Date.now() < deadline) {
		if (started.done) return `It stopped while starting. ${lastWords(started.said)}`;
		if ((await answers()) && !started.done) return null;
		await sleep(250);
	}
	return 'It started, but did not answer.';
}

/** Changes the running server for another version, or for itself again. */
async function change(/** @type {string} */ version) {
	const from = server.app;
	const to = downloaded(version);
	if (!to) return log(`There is no version ${version} to change to.`);

	changing = true;
	try {
		log(`Changing from ${from.version} to ${version}.`);
		await stop(server);
		if (stopping) process.exit(0);

		// Written down first. If the power goes now, the next start finds out.
		const state = { ...readState(), failed: undefined };
		const backup = backUp(version);
		writeState({ ...state, trying: { version, backup } });

		server = run(to);
		const problem = await problemWith(server);
		if (stopping) {
			await server.exited;
			process.exit(0);
		}

		if (!problem) {
			const settled = { current: version, previous: from.version };
			writeState(settled);
			tidy(settled);
			log(`Now running ${version}.`);
		} else {
			log(`Version ${version} does not work here, so ${from.version} is coming back. ${problem}`);
			await stop(server);
			restore(backup);
			writeState({ ...state, failed: failure(version, problem) });
			server = run(from);
		}
	} catch (err) {
		// A full disk, most likely. Whatever is running, or nothing, is not to be
		// trusted: starting again from the beginning puts it right.
		console.error('[launcher] The change went wrong:', err);
		server.process.kill('SIGKILL');
		process.exit(1);
	}
	changing = false;
	if (server.done) process.exit(1);
}

const failure = (/** @type {string} */ version, /** @type {string} */ reason) => ({
	version,
	reason: reason.slice(0, 1000),
	at: new Date().toISOString()
});

for (const signal of /** @type {const} */ (['SIGTERM', 'SIGINT', 'SIGHUP'])) {
	process.on(signal, () => {
		stopping = true;
		server?.process.kill(signal);
	});
}

// Stopped in the middle of a change, by a power cut or by somebody. Nobody can
// say how far the new version got, so it is as if it had not been tried.
const { trying, ...state } = readState();
if (trying) {
	log(`The change to ${trying.version} was interrupted. Putting the database back as it was.`);
	restore(trying.backup);
	writeState({ ...state, failed: failure(trying.version, 'It was interrupted.') });
}

server = run(newest());
