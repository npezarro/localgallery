import { openDb } from '../src/engine/db.js'; import { Library } from '../src/engine/library.js'; import { Importer } from '../src/engine/importer.js';
const db = openDb(process.argv[2]), lib = new Library(db); await new Importer(db, lib, { workers: 2 }).run(+process.argv[3]); process.exit(0);
