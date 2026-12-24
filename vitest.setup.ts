import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll } from 'vitest';

/**
 * A data directory for each test file.
 *
 * Not a development or production one, whatever is on the command line, and not
 * each other's either. They used to share one, and on a machine where it did not
 * exist yet several opened the same new database at the same moment. Switching
 * that to write-ahead logging does not wait its turn, so now and then one of them
 * failed with "database is locked".
 */
const dir = mkdtempSync(join(tmpdir(), 'vitrine-vitest-'));
process.env.DATA_DIR = dir;

afterAll(() => rmSync(dir, { recursive: true, force: true }));
