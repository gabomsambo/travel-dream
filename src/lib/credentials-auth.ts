import { sql } from 'drizzle-orm';
import bcrypt from 'bcryptjs';
import { db } from '@/db';
import { users } from '@/db/schema';
import { normalizeEmail } from '@/lib/auth-email';
import { activePasswordHash, isPendingAccount } from '@/lib/credential-account-state';

const DUMMY_PASSWORD_HASH = '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';

export async function authorizeCredentials(emailInput: string, password: string) {
  const email = normalizeEmail(emailInput);
  const [user] = await db.select().from(users).where(sql`lower(${users.email}) = ${email}`).limit(1);
  // Always run one bcrypt comparison so a missing account answers as slowly as a wrong password.
  const storedHash = user?.hashedPassword;
  const passwordValid = await bcrypt.compare(password, storedHash ? activePasswordHash(storedHash) : DUMMY_PASSWORD_HASH);

  // A pending sign-up has not confirmed its email yet. Legacy accounts from before
  // verification existed have no pending marker and keep logging in.
  if (!user || !storedHash || isPendingAccount(user) || !passwordValid) {
    throw new Error('Invalid email or password');
  }

  return {
    id: user.id,
    email: user.email,
    name: user.name,
    image: user.image,
  };
}
