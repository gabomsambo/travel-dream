/**
 * A credentials account is in one of three states, told apart without a schema
 * change:
 *
 * - verified: `email_verified` is set.
 * - pending: created by sign-up since email verification shipped and not yet
 *   confirmed. Its password hash carries PENDING_PREFIX, so it cannot log in,
 *   a later sign-up for the same email may replace its password, and a Google
 *   sign-in for that email may remove it (it can never have owned any data).
 * - legacy: `email_verified` NULL with an unprefixed hash, created before
 *   verification existed. It keeps logging in, and sign-up never touches it.
 */
const PENDING_PREFIX = 'pending:';

export function toPendingPasswordHash(bcryptHash: string): string {
  return `${PENDING_PREFIX}${bcryptHash}`;
}

/** The bcrypt hash to compare a password against, with any pending marker removed. */
export function activePasswordHash(storedHash: string): string {
  return storedHash.startsWith(PENDING_PREFIX) ? storedHash.slice(PENDING_PREFIX.length) : storedHash;
}

interface CredentialAccountFields {
  emailVerified: Date | null;
  hashedPassword: string | null;
}

export function isPendingAccount(user: CredentialAccountFields): boolean {
  return !user.emailVerified && (user.hashedPassword?.startsWith(PENDING_PREFIX) ?? false);
}
