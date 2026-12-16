import { keyedFlight } from '../editors/vscode/src/keyedFlight';

describe('keyedFlight', () => {
  it('same key shares one run; a different key (the file changed) starts its own; a settled key runs again', async () => {
    const flight = keyedFlight<string>();
    const resolvers: Array<(v: string) => void> = [];
    let starts = 0;
    const start = () => new Promise<string>((r) => { starts++; resolvers.push(r); });
    const a1 = flight('a|1', start);
    const a2 = flight('a|1', start);
    const a3 = flight('a|2', start);
    expect(a1).toBe(a2);
    expect(a3).not.toBe(a1);
    expect(starts).toBe(2);
    resolvers[0]('old');
    resolvers[1]('new');
    expect(await a1).toBe('old');
    expect(await a3).toBe('new');
    await Promise.resolve();
    const a4 = flight('a|1', () => Promise.resolve('again'));
    expect(await a4).toBe('again');
  });
  it('a rejected run is forgotten', async () => {
    const flight = keyedFlight<number>();
    await expect(flight('k', () => Promise.reject(new Error('x')))).rejects.toThrow('x');
    await Promise.resolve();
    expect(await flight('k', () => Promise.resolve(1))).toBe(1);
  });
});
