/** Text for the inside of a LIKE pattern: % and _ are searched for as typed instead of matching anything. */
export const likeText = (value: string): string => value.replace(/[\\%_]/g, '\\$&');
