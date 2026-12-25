import { createResourceNote, resourceLimitsFromEnv } from '../src/util/resourceNote';

// b1351 P5: one line per limit kind per process, nothing below the limit.
const MB = 1024 * 1024;

describe('resourceLimitsFromEnv', () => {
  it('defaults to 10,000 files and 1 GB of heap', () => {
    expect(resourceLimitsFromEnv({})).toEqual({ files: 10_000, heapBytes: 1024 * MB });
  });

  it('C4MP_NOTE_FILES and C4MP_NOTE_HEAP_MB override (the legacy C4PM_ names too)', () => {
    expect(resourceLimitsFromEnv({ C4MP_NOTE_FILES: '50', C4MP_NOTE_HEAP_MB: '256' })).toEqual({ files: 50, heapBytes: 256 * MB });
    expect(resourceLimitsFromEnv({ C4PM_NOTE_FILES: '7' }).files).toBe(7);
  });

  it('a value that is not a whole number above 0 throws and names the variable', () => {
    expect(() => resourceLimitsFromEnv({ C4MP_NOTE_FILES: 'lots' })).toThrow(/C4MP_NOTE_FILES must be a whole number above 0, got 'lots'/);
    expect(() => resourceLimitsFromEnv({ C4MP_NOTE_HEAP_MB: '0' })).toThrow(/C4MP_NOTE_HEAP_MB/);
  });
});

describe('createResourceNote', () => {
  const make = () => {
    const lines: string[] = [];
    const note = createResourceNote({ files: 10, heapBytes: 100 * MB }, (l) => void lines.push(l));
    return { lines, note };
  };

  it('writes one line when the file count passes the limit, and none on the second call', () => {
    const { lines, note } = make();
    note.check({ files: 11, heapBytes: 50 * MB, ms: 2500 });
    note.check({ files: 500, heapBytes: 50 * MB, ms: 100 });
    expect(lines).toEqual([
      'resource note: 11 files passed the limit 10; heap 50 MB, check took 2.5 s. Open a smaller folder or add folders to config ignore.',
    ]);
  });

  it('writes one line when the heap passes the limit, and none on the second call', () => {
    const { lines, note } = make();
    note.check({ files: 3, heapBytes: 150 * MB, ms: 1000 });
    note.check({ files: 3, heapBytes: 400 * MB, ms: 1000 });
    expect(lines).toEqual([
      'resource note: heap 150 MB passed the limit 100 MB; 3 files, check took 1.0 s. Open a smaller folder or add folders to config ignore.',
    ]);
  });

  it('is silent at or below both limits', () => {
    const { lines, note } = make();
    note.check({ files: 10, heapBytes: 100 * MB, ms: 10 });
    note.check({ heapBytes: 1, ms: 10 });
    expect(lines).toEqual([]);
  });

  it('writes one line per kind: files first, heap later', () => {
    const { lines, note } = make();
    note.check({ files: 20, heapBytes: 1 * MB, ms: 10 });
    note.check({ files: 20, heapBytes: 200 * MB, ms: 10 });
    note.check({ files: 30, heapBytes: 300 * MB, ms: 10 });
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('20 files passed the limit 10');
    expect(lines[1]).toContain('heap 200 MB passed the limit 100 MB');
  });

  it('a measure without a file count only checks the heap', () => {
    const { lines, note } = make();
    note.check({ heapBytes: 200 * MB, ms: 10 });
    expect(lines).toEqual([expect.stringMatching(/^resource note: heap 200 MB passed the limit 100 MB; check took 0\.0 s\./)]);
  });
});
