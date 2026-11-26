import { HttpException, HttpStatus, Injectable } from "@nestjs/common";

const MAX_FAILURES = 5;
const WINDOW_MS = 15 * 60_000;

/**
 * Minimal in-memory brute-force protection for /auth/login.
 *
 * After MAX_FAILURES wrong passwords for the same email within WINDOW_MS, further attempts are refused with 429 until the window
 * passes. A successful login clears the counter. Keyed by email only: every
 * login arrives from the Next.js server, so the client IP isn't meaningful here.
 * Single-instance only, which is all this app runs as.
 */
@Injectable()
export class LoginThrottle {
  private readonly failures = new Map<string, { count: number; first: number }>();

  private keys(email: string) {
    return [email.trim().toLowerCase()];
  }

  assertAllowed(email: string) {
    const now = Date.now();
    for (const key of this.keys(email)) {
      const entry = this.failures.get(key);
      if (!entry) continue;
      if (now - entry.first > WINDOW_MS) {
        this.failures.delete(key);
        continue;
      }
      if (entry.count >= MAX_FAILURES) {
        const minutes = Math.ceil((WINDOW_MS - (now - entry.first)) / 60_000);
        throw new HttpException(
          `Too many failed attempts. Try again in ${minutes} minute(s).`,
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }
  }

  recordFailure(email: string) {
    const now = Date.now();
    for (const key of this.keys(email)) {
      const entry = this.failures.get(key);
      if (!entry || now - entry.first > WINDOW_MS) {
        this.failures.set(key, { count: 1, first: now });
      } else {
        entry.count += 1;
      }
    }
  }

  recordSuccess(email: string) {
    for (const key of this.keys(email)) this.failures.delete(key);
  }
}
