import { sql } from 'drizzle-orm';
import bcrypt from 'bcryptjs';
import { db } from '@/db';
import { users } from '@/db/schema';
import { normalizeEmail } from '@/lib/auth-email';

const DUMMY_PASSWORD_HASH = '$2a$10$N9qo8uLOickgx2ZMRZoMyeIjZAgcfl7p92ldGxad68LJZdL17lhWy';

export async function authorizeCredentials(emailInput: string, password: string) {
  const email = normalizeEmail(emailInput);
  const [user] = await db.select().from(users).where(sql`lower(${users.email}) = ${email}`).limit(1);
  const passwordValid = await bcrypt.compare(password, user?.hashedPassword ?? DUMMY_PASSWORD_HASH);

  if (!user || !user.hashedPassword || !user.emailVerified || !passwordValid) {
    throw new Error('Invalid email or password');
  }

  return {
    id: user.id,
    email: user.email,
    name: user.name,
    image: user.image,
  };
}
