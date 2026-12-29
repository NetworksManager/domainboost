/** One line of JSON per event on stdout. Never give it a password, an auth code or a contact. */
export interface Log {
  info(event: string, data?: object): void;
  warn(event: string, data?: object): void;
  error(event: string, data?: object): void;
}

export function consoleLog(): Log {
  const write = (level: string) => (event: string, data: object = {}) => console.log(JSON.stringify({ at: new Date().toISOString(), level, event, ...data }));
  return { info: write('info'), warn: write('warn'), error: write('error') };
}

export const silentLog: Log = { info() {}, warn() {}, error() {} };
