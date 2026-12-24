// The Cookie header of a signed-in admin, for tests that are about something else.
import { newSession, sessionCookie } from "../auth.js";
export const adminCookie = async (hash) => sessionCookie(await newSession({ ADMIN_PASSWORD_HASH: hash })).split(";")[0];
