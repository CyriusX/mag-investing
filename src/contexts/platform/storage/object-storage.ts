export interface ObjectStorage {
  putFile(key: string, sourcePath: string): Promise<void>;
}
