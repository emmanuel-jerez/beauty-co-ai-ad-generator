import { filesForAdItem } from "../../ad-output-items";
import { AdOutputItemCard } from "./components/AdOutputItemCard";
import type { AdOutputGalleryProps } from "./AdOutputGallery.types";

/**
 * One immutable ad version as a reviewable gallery (product brief §21): every
 * requested item with its placement, real copy, and real generated images.
 * Images are private objects at server-generated pathnames and render only
 * through the exact-path, short-lived read URLs the loader minted for the
 * published accepted output (invariant 7); copy renders strictly as text. The
 * version itself is never edited in place — refinement is a later version.
 */
export function AdOutputGallery({
  brief,
  outputId,
  content,
  files,
}: AdOutputGalleryProps) {
  return (
    <ol aria-label="Generated ad items" className="grid gap-4 md:grid-cols-2">
      {content.items.map((item, index) => (
        <AdOutputItemCard
          key={index}
          position={index + 1}
          item={item}
          brief={brief}
          files={filesForAdItem(files, outputId, index)}
        />
      ))}
    </ol>
  );
}
