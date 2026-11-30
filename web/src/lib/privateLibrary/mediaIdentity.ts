import { sha256Hex } from "../checksum";
import type { QuestionImageAttachment } from "../questionAttachments";

// Only the review-document adapter can distinguish an omitted package size
// from an explicit invalid zero. JSON cannot carry this runtime-only marker.
export const UNSPECIFIED_PRIVATE_REVIEW_IMAGE_SIZE = Symbol("unspecified-private-review-image-size");
type ReviewImage = QuestionImageAttachment & { [UNSPECIFIED_PRIVATE_REVIEW_IMAGE_SIZE]?: true };

export function unspecifiedPrivateReviewImageChecksum(attachment: QuestionImageAttachment): string | undefined {
  if ((attachment as ReviewImage)[UNSPECIFIED_PRIVATE_REVIEW_IMAGE_SIZE] !== true || attachment.id !== attachment.blobKey) return undefined;
  return /^private-library:sha256:([a-f0-9]{64})$/.exec(attachment.blobKey)?.[1];
}

export async function privateReviewImageBytesMatch(attachment: QuestionImageAttachment, bytes: Uint8Array): Promise<boolean> {
  if ((attachment as ReviewImage)[UNSPECIFIED_PRIVATE_REVIEW_IMAGE_SIZE] !== true) return true;
  const checksum = unspecifiedPrivateReviewImageChecksum(attachment);
  return checksum !== undefined && await sha256Hex(bytes) === checksum;
}
