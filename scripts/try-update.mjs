/**
 * Updates a real gallery to a real bundle, and then to one that does not work.
 *
 *     node scripts/try-update.mjs vitrine-0.2.0-linux-x64.tar.gz
 *
 * The bundle is installed as it is, and offered back to itself under a higher
 * version number by a pretend GitHub, signed with a key made for the occasion.
 * Everything between the button and the restarted server is the real thing.
 */
import { spawn, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

const bundle = resolve(process.argv[2] ?? '');
const platform = `${process.platform}-${process.arch}`;
const work = mkdtempSync(join(tmpdir(), 'vitrine-update-'));
const PORT = 4599;
const FEED = 4598;
const BASE = `http://127.0.0.1:${PORT}`;

function run(command, ...args) {
	const { status, stderr } = spawnSync(command, args, { encoding: 'utf8' });
	if (status !== 0) throw new Error(`${command} failed: ${stderr}`);
}
function check(condition, what) {
	if (!condition) throw new Error(`Not so: ${what}`);
	console.log(`  ok  ${what}`);
}

const app = join(work, 'app');
mkdirSync(app);
run('tar', '-xzf', bundle, '-C', app);
const packageFile = join(app, 'package.json');
const original = readFileSync(packageFile, 'utf8');
const installed = JSON.parse(original).version;

const { privateKey, publicKey } = generateKeyPairSync('ed25519');

/** The same bundle under another number, optionally broken. */
function release(version, broken = false) {
	const name = `vitrine-${version}-${platform}.tar.gz`;
	const copy = join(work, version);
	mkdirSync(copy);
	run('tar', '-xzf', bundle, '-C', copy);
	writeFileSync(
		join(copy, 'package.json'),
		JSON.stringify({ ...JSON.parse(original), version }, null, '\t')
	);
	if (broken) writeFileSync(join(copy, 'build/index.js'), 'throw new Error("made to fail");');
	run('tar', '-czf', join(work, name), '-C', copy, '.');
	rmSync(copy, { recursive: true });

	const file = readFileSync(join(work, name));
	const sums = Buffer.from(`${createHash('sha256').update(file).digest('hex')}  ${name}\n`);
	return {
		version,
		files: {
			[name]: file,
			SHA256SUMS: sums,
			'SHA256SUMS.sig': Buffer.from(sign(null, sums, privateKey).toString('base64'))
		}
	};
}

let offered = release('90.0.0');
const feed = createServer((request, response) => {
	const name = request.url.slice(1);
	if (offered.files[name]) return response.end(offered.files[name]);
	response.end(
		JSON.stringify({
			tag_name: `v${offered.version}`,
			html_url: 'http://example.invalid',
			published_at: new Date().toISOString(),
			assets: Object.entries(offered.files).map(([name, file]) => ({
				name,
				size: file.length,
				browser_download_url: `http://127.0.0.1:${FEED}/${name}`
			}))
		})
	);
}).listen(FEED, '127.0.0.1');

const launcher = spawn(process.execPath, ['launcher.js'], {
	cwd: app,
	stdio: ['ignore', 'inherit', 'inherit'],
	env: {
		...process.env,
		NODE_ENV: 'production',
		HOST: '127.0.0.1',
		PORT: String(PORT),
		ORIGIN: BASE,
		DATA_DIR: join(work, 'data'),
		ADMIN_EMAIL: 'try@example.com',
		ADMIN_PASSWORD: 'bootstrappassword',
		UPDATE_FEED: `http://127.0.0.1:${FEED}/latest`,
		UPDATE_PUBLIC_KEY: publicKey.export({ type: 'spki', format: 'der' }).toString('base64')
	}
});

let cookie = '';
async function ask(path, { form, ...options } = {}) {
	const answer = await fetch(BASE + path, {
		redirect: 'manual',
		...options,
		...(form ? { method: 'POST', body: new URLSearchParams(form) } : {}),
		headers: { origin: BASE, cookie }
	});
	const set = answer.headers.getSetCookie().map((c) => c.split(';')[0]);
	if (set.length) cookie = set.join('; ');
	return answer;
}

/** Asks until it is so, taking no answer at all as "not yet". */
async function until(what, isSo, seconds = 90) {
	const deadline = Date.now() + seconds * 1000;
	while (Date.now() < deadline) {
		const answer = await ask('/api/updates')
			.then((r) => (r.ok ? r.json() : null))
			.catch(() => null);
		if (answer && isSo(answer)) {
			console.log(`  ok  ${what}`);
			return answer;
		}
		await sleep(300);
	}
	throw new Error(`Still not so after ${seconds} seconds: ${what}`);
}

try {
	for (let i = 0; i < 100 && !(await ask('/').catch(() => null)); i++) await sleep(200);
	check((await ask('/api/updates')).status === 401, 'a stranger is told nothing');

	await ask('/login', { form: { email: 'try@example.com', password: 'bootstrappassword' } });
	const next = 'rotatedpassword123';
	await ask('/password', { form: { current: 'bootstrappassword', next, confirm: next } });

	const before = await (await ask('/api/updates')).json();
	check(before.version === installed, `it is ${installed}`);
	check(before.obstacle === null, 'nothing stands in the way of an update');
	check(before.available?.version === '90.0.0', 'a newer version is offered');

	check((await ask('/api/updates', { method: 'POST' })).status === 202, 'the update starts');
	await until('90.0.0 is running, and still knows who is signed in', (s) => s.version === '90.0.0');

	offered = release('91.0.0', true);
	await ask('/api/updates?again');
	await ask('/api/updates', { method: 'POST' });
	const after = await until('one that does not work is undone, and says why', (s) =>
		/made to fail/.test(s.problem ?? '')
	);
	check(after.version === '90.0.0', '90.0.0 is back');

	offered = release('92.0.0');
	offered.files['SHA256SUMS.sig'] = Buffer.from(Buffer.alloc(64).toString('base64'));
	await ask('/api/updates?again');
	await ask('/api/updates', { method: 'POST' });
	await until('one with a false signature is refused', (s) => /not signed/.test(s.problem ?? ''));
	console.log('Updating works.');
} catch (err) {
	console.error(err);
	process.exitCode = 1;
} finally {
	launcher.kill('SIGTERM');
	await new Promise((resolve) => launcher.once('exit', resolve));
	feed.close();
	rmSync(work, { recursive: true, force: true });
}
