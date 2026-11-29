export function logNewUserCreated(): void {
  console.log('New user created');
}

export const authEvents = {
  async createUser(_event: { user: { email?: string | null } }): Promise<void> {
    logNewUserCreated();
  },
};
