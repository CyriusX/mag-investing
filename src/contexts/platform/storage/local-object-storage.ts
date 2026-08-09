import { copyFile, mkdir, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { env } from '../../../shared/config/env.js';
import type { ObjectStorage } from './object-storage.js';

export class LocalObjectStorage implements ObjectStorage {
  async putFile(key: string, sourcePath: string): Promise<void> {
    const destination = join(env.RAW_STORAGE_PATH, key);
    const temporary = `${destination}.part`;
    await mkdir(dirname(destination), { recursive: true });
    await copyFile(sourcePath, temporary);
    await rename(temporary, destination);
  }
}
