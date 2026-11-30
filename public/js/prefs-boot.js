// Side-effect entry imported first by app.js: start mirroring durable preferences to the
// backend before any other module can write one (see prefs.js).
import { installDurablePrefs } from './prefs.js';

if (typeof window !== 'undefined') installDurablePrefs();
