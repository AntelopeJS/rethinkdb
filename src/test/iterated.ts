export async function Iterated<T>(rows: AsyncIterable<T>): Promise<T[]> {
  const read: T[] = [];
  for await (const row of rows) {
    read.push(row);
  }
  return read;
}
