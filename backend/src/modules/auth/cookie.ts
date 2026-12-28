import type { FastifyReply } from 'fastify';

const NAME = 'mm_session';
const DEVICE = 'mm_device';
/** Больше браузеры не хранят. */
const DEVICE_MAX_AGE = 400 * 24 * 3600;
/** Secure выключается только для локальной разработки по http. */
const attributes = () => `Path=/api; HttpOnly; SameSite=Strict${process.env.COOKIE_INSECURE === '1' ? '' : '; Secure'}`;

function read(header: string | undefined, name: string): string | undefined {
  return header
    ?.split(';')
    .map((x) => x.trim())
    .find((x) => x.startsWith(`${name}=`))
    ?.slice(name.length + 1);
}
export const readSessionCookie = (header: string | undefined) => read(header, NAME);
export const setSessionCookie = (reply: FastifyReply, token: string) => reply.header('set-cookie', `${NAME}=${token}; ${attributes()}`);
export const clearSessionCookie = (reply: FastifyReply) => reply.header('set-cookie', `${NAME}=; Max-Age=0; ${attributes()}`);

/** Телевизор или планшет в холле: переживает перезагрузку, отзывается в разделе «Устройства». */
export const readDeviceCookie = (header: string | undefined) => read(header, DEVICE);
export const setDeviceCookie = (reply: FastifyReply, token: string) => reply.header('set-cookie', `${DEVICE}=${token}; Max-Age=${DEVICE_MAX_AGE}; ${attributes()}`);
