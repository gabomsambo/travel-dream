/**
 * Public sign-up and resend answer no sooner than this after the request
 * started, so the extra database writes for a new or pending account do not
 * tell a caller whether an email is already registered. Mail goes out after
 * the response, so delivery time never counts toward it.
 */
export const AUTH_RESPONSE_FLOOR_MS = 800;

export async function waitForResponseFloor(startedAt: number, floorMs = AUTH_RESPONSE_FLOOR_MS): Promise<void> {
  const remaining = startedAt + floorMs - Date.now();
  if (remaining > 0) await new Promise((resolve) => setTimeout(resolve, remaining));
}
