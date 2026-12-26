// SPDX-License-Identifier: MIT
import { DatabaseSync } from 'node:sqlite';
import { closeSync, lstatSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';

function checkPrivate(path, directory) {
  const info = lstatSync(path);
  if ((directory ? !info.isDirectory() : !info.isFile() || info.nlink !== 1) ||
      info.uid !== process.getuid() || (info.mode & 0o077))
    throw new Error('Use a private local mission directory owned by the operator.');
}

// One operator account per private checkout. No HTTP listener or peer access to this store.
export function openMission(id, initial) {
  if (!/^[a-z][a-z0-9-]{0,47}$/.test(id) || typeof id !== 'string')
    throw new Error('Use a short lowercase mission ID.');
  if (!process.getuid) throw new Error('Private mission storage requires a POSIX account.');
  const root = 'results';
  const dir = join(root, 'autonomy');
  const file = join(dir, id + '.sqlite');
  if (initial) mkdirSync(root, { recursive: true, mode: 0o700 });
  const info = lstatSync(root);
  if (!info.isDirectory() || info.uid !== process.getuid() || info.mode & 0o022)
    throw new Error('Unsafe results directory.');
  if (initial) mkdirSync(dir, { recursive: true, mode: 0o700 });
  checkPrivate(dir, true);
  if (initial) closeSync(openSync(file, 'wx', 0o600));
  checkPrivate(file, false);
  const db = new DatabaseSync(file, { allowExtension: false });
  db.exec('PRAGMA busy_timeout=2000; PRAGMA synchronous=FULL; PRAGMA trusted_schema=OFF;');
  if (initial) {
    db.exec('CREATE TABLE mission (id INTEGER PRIMARY KEY CHECK(id = 1), data TEXT NOT NULL)');
    db.prepare('INSERT INTO mission VALUES (1,?)').run(JSON.stringify(initial));
  }
  const get = db.prepare('SELECT data FROM mission WHERE id=1');
  const put = db.prepare('UPDATE mission SET data=? WHERE id=1');
  const read = () => JSON.parse(get.get().data);
  function change(fn) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const state = read();
      const result = fn(state);
      put.run(JSON.stringify(state));
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return { read, change, close: () => db.close() };
}
