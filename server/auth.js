import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { getSetting, setSetting } from './db.js';

const COOKIE = 'merkkasten';
const LIFETIME = 60 * 86_400; // Sekunden
const WINDOW = 15 * 60_000;
const MAX_FAILS = 10;

const same = (a, b) => {
  const [x, y] = [a, b].map((s) => createHmac('sha256', 'cmp').update(String(s)).digest());
  return timingSafeEqual(x, y);
};

// Optionaler Schutz mit einem einzigen Passwort. Ohne APP_PASSWORD ist die App offen.
export function createAuth(db, password) {
  let secret = getSetting(db, 'session_secret');
  if (!secret) setSetting(db, 'session_secret', secret = randomBytes(32).toString('hex'));
  const sign = (exp) => createHmac('sha256', `${secret}:${password}`).update(String(exp)).digest('hex');
  const fails = new Map();

  return {
    enabled: !!password,
    check(req) {
      if (!password) return true;
      const token = new RegExp(`(?:^|;\\s*)${COOKIE}=(\\d+)\\.([0-9a-f]+)`).exec(req.headers.cookie ?? '');
      return !!token && +token[1] > Date.now() / 1000 && same(token[2], sign(token[1]));
    },
    // Liefert das Cookie, null bei falschem Passwort oder 'locked' nach zu vielen Versuchen.
    login(ip, attempt) {
      const now = Date.now();
      const recent = (fails.get(ip) ?? []).filter((t) => t > now - WINDOW);
      if (recent.length >= MAX_FAILS) return 'locked';
      if (!same(attempt, password)) {
        if (fails.size > 10_000) fails.clear();
        fails.set(ip, [...recent, now]);
        return null;
      }
      fails.delete(ip);
      const exp = Math.floor(now / 1000) + LIFETIME;
      return `${COOKIE}=${exp}.${sign(exp)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${LIFETIME}`;
    },
    logout: `${COOKIE}=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0`,
  };
}
