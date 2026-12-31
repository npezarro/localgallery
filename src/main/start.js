// Entry point. The same program also runs, without a window, as the thumbnail helper (see thumb-helper.js).
import { HELPER, serve } from './thumb-helper.js';

if (process.argv.includes(HELPER)) serve(); else await import('./main.js');
