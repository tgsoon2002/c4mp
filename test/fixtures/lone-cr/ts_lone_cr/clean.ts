export function alpha(a: number): number {
  return a + 1;
}

export const beta = (b: string) => {
  return b.toUpperCase();
};

export class Gamma {
  run(x: number) {
    return x * 2;
  }
  static make() {
    return new Gamma();
  }
}

export function delta() {
  return 'd';
}

export async function omega(): Promise<void> {
  await Promise.resolve();
}
