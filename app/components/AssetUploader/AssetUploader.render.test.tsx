// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { BlobUploadError } from "~/lib/storage/upload-errors";

const uploadPrivateAsset = vi.fn();

vi.mock("~/lib/storage/upload.client", () => ({
  uploadPrivateAsset: (file: File, purpose: string) =>
    uploadPrivateAsset(file, purpose),
}));

const { AssetUploader } = await import("./AssetUploader");

const POLICY = {
  allowedContentTypes: ["image/png", "image/webp"],
  maximumSizeInBytes: 8,
} as const;

const onUploadSettled = vi.fn();

function renderUploader(): ReturnType<typeof render> {
  return render(
    <AssetUploader policy={POLICY} onUploadSettled={onUploadSettled} />,
  );
}

function fileInput(): HTMLInputElement {
  const input = screen.getByLabelText("Choose reference files");
  if (!(input instanceof HTMLInputElement)) {
    throw new Error("The picker label is not attached to a file input.");
  }
  return input;
}

function choose(...files: readonly File[]): void {
  const input: HTMLInputElement = fileInput();
  Object.defineProperty(input, "files", {
    value: files,
    configurable: true,
  });
  fireEvent.change(input);
}

beforeEach(() => {
  uploadPrivateAsset.mockReset();
  onUploadSettled.mockReset();
});

afterEach(() => {
  cleanup();
});

describe("asset uploader", () => {
  it("names the formats and the ceiling this deployment enforces", () => {
    renderUploader();

    expect(screen.getByText(/PNG and WebP/u)).not.toBeNull();
    expect(screen.getByText(/up to 8 bytes each/u)).not.toBeNull();
    expect(fileInput().getAttribute("accept")).toBe("image/png,image/webp");
  });

  // The prepare route enforces the same allowlist. Checking here is what turns
  // a rejected request into a sentence naming the accepted formats.
  it("refuses a format the deployment does not admit without sending it", () => {
    renderUploader();

    choose(new File(["x"], "notes.pdf", { type: "application/pdf" }));

    expect(screen.getByRole("alert").textContent).toContain(
      "does not accept application/pdf",
    );
    expect(screen.getByText("Not sent")).not.toBeNull();
    expect(uploadPrivateAsset).not.toHaveBeenCalled();
  });

  it("refuses a file over the byte ceiling without sending it", () => {
    renderUploader();

    choose(new File(["far too many bytes"], "huge.png", { type: "image/png" }));

    expect(screen.getByRole("alert").textContent).toContain(
      "over the 8 bytes limit",
    );
    expect(uploadPrivateAsset).not.toHaveBeenCalled();
  });

  it("refuses an empty file", () => {
    renderUploader();

    choose(new File([], "empty.png", { type: "image/png" }));

    expect(screen.getByRole("alert").textContent).toContain(
      "This file is empty",
    );
    expect(uploadPrivateAsset).not.toHaveBeenCalled();
  });

  // §10.1's declared purpose. Phase 2 ingests Library reference candidates and
  // nothing else, so the panel declares it rather than offering a choice.
  it("sends an admitted file through the storage seam as a library reference", async () => {
    uploadPrivateAsset.mockResolvedValue({ prepared: { assetId: "asset-1" } });
    renderUploader();
    const file = new File(["ok"], "hero.png", { type: "image/png" });

    choose(file);

    expect(screen.getByText("Sending")).not.toBeNull();
    expect(uploadPrivateAsset).toHaveBeenCalledExactlyOnceWith(
      file,
      "library_reference",
    );
    expect(await screen.findByText("Sent to quarantine")).not.toBeNull();
    await waitFor(() => {
      expect(onUploadSettled).toHaveBeenCalledOnce();
    });
  });

  // "Sent to quarantine", never "ready": the bytes are in the private
  // quarantine prefix and nothing has validated them (invariant 3).
  it("never calls a finished transfer ready", async () => {
    uploadPrivateAsset.mockResolvedValue({ prepared: { assetId: "asset-1" } });
    renderUploader();

    choose(new File(["ok"], "hero.png", { type: "image/png" }));

    expect(await screen.findByText("Sent to quarantine")).not.toBeNull();
    expect(screen.queryByText("Ready")).toBeNull();
  });

  it("shows the reason a transfer failed and still asks the server", async () => {
    uploadPrivateAsset.mockRejectedValue(
      new BlobUploadError("The upload could not be prepared."),
    );
    renderUploader();

    choose(new File(["ok"], "hero.png", { type: "image/png" }));

    expect(
      await screen.findByText("The upload could not be prepared."),
    ).not.toBeNull();
    await waitFor(() => {
      expect(onUploadSettled).toHaveBeenCalledOnce();
    });
  });

  it("falls back to its own sentence when the failure carries none", async () => {
    uploadPrivateAsset.mockRejectedValue("something opaque");
    renderUploader();

    choose(new File(["ok"], "hero.png", { type: "image/png" }));

    expect(
      await screen.findByText("The upload did not complete. Try again."),
    ).not.toBeNull();
  });

  // Found by the Playwright pass: an unwrapped SDK rejection put "Vercel Blob:
  // Failed to retrieve the presigned URL" in front of an employee. Only a
  // message this repository wrote is ever shown.
  it("never shows a vendor failure message", async () => {
    uploadPrivateAsset.mockRejectedValue(
      new Error("Vercel Blob: Failed to retrieve the presigned URL"),
    );
    renderUploader();

    choose(new File(["ok"], "hero.png", { type: "image/png" }));

    expect(
      await screen.findByText("The upload did not complete. Try again."),
    ).not.toBeNull();
    expect(screen.queryByText(/Vercel Blob/u)).toBeNull();
  });

  it("takes files from a drop as well as from the picker", () => {
    uploadPrivateAsset.mockResolvedValue({ prepared: { assetId: "asset-1" } });
    renderUploader();
    const file = new File(["ok"], "dropped.png", { type: "image/png" });

    fireEvent.drop(screen.getByText(/up to 8 bytes each/u), {
      dataTransfer: { files: [file] },
    });

    expect(uploadPrivateAsset).toHaveBeenCalledExactlyOnceWith(
      file,
      "library_reference",
    );
  });

  it("keeps the native picker tabbable and reflects its focus on the drop zone", () => {
    renderUploader();

    const input: HTMLInputElement = fileInput();
    input.focus();

    expect(input.tabIndex).toBe(0);
    expect(document.activeElement).toBe(input);
    expect(input.parentElement?.classList).toContain("focus-within:ring-2");
    expect(input.parentElement?.classList).toContain(
      "focus-within:border-ring",
    );
  });

  it("clears settled rows and keeps the ones still transferring", async () => {
    uploadPrivateAsset.mockReturnValue(new Promise(() => {}));
    renderUploader();
    choose(new File(["ok"], "inflight.png", { type: "image/png" }));
    choose(new File(["x"], "notes.pdf", { type: "application/pdf" }));

    fireEvent.click(screen.getByRole("button", { name: "Clear finished" }));

    await waitFor(() => {
      expect(screen.queryByText("notes.pdf")).toBeNull();
    });
    expect(screen.getByText("inflight.png")).not.toBeNull();
  });

  it("shows nothing about this session until a file is chosen", () => {
    renderUploader();

    expect(screen.queryByText("This session")).toBeNull();
  });
});
