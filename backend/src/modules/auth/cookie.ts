import type { FastifyReply } from 'fastify';

const NAME = 'mm_session';
/** Secure выключается только для локальной разработки по http. */
const attributes = () => `Path=/api; HttpOnly; SameSite=Strict${process.env.COOKIE_INSECURE === '1' ? '' : '; Secure'}`;

export function readSessionCookie(header: string | undefined): string | undefined {
  return header
    ?.split(';')
    .map((x) => x.trim())
    .find((x) => x.startsWith(`${NAME}=`))
    ?.slice(NAME.length + 1);
}
export const setSessionCookie = (reply: FastifyReply, token: string) => reply.header('set-cookie', `${NAME}=${token}; ${attributes()}`);
export const clearSessionCookie = (reply: FastifyReply) => reply.header('set-cookie', `${NAME}=; Max-Age=0; ${attributes()}`);
