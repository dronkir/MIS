import { IsDateString, Matches } from 'class-validator';

/** Календарный день YYYY-MM-DD по времени клиники. */
export const IsDay = (message: { message: string }) => (target: object, key: string) => {
  Matches(/^\d{4}-\d{2}-\d{2}$/, message)(target, key);
  IsDateString({ strict: true }, message)(target, key);
};
