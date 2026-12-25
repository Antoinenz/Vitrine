import { derivativePath, exists } from './storage';
import type { Photo } from './db/schema';

/**
 * The file a visitor downloads for a video whose original they may not have,
 * because it is without the watermark or says where it was taken.
 *
 * The full-size copy, or until there is one, the film they have been watching.
 * Neither has anything in it that it should not.
 */
export async function videoToHandOut(
	photo: Pick<Photo, 'copyKey' | 'videoKey'>
): Promise<string | null> {
	if (photo.copyKey && (await exists(derivativePath(photo.copyKey)))) return photo.copyKey;
	return photo.videoKey;
}
