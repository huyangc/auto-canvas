import type { DocumentTextFace } from "@icm/model";

/**
 * The serif choice's stack (#1725): ICM Serif, the served subset of
 * Liberation Serif; Liberation Serif or Times New Roman where a viewer has
 * them and not ICM Serif; DejaVu Sans for symbols none of them draw.
 */
export const SERIF_FONT_FAMILY =
  "'ICM Serif','Liberation Serif','Times New Roman',Times,'DejaVu Sans',serif";

/**
 * The stack of each face a Document may choose instead of Metropolis
 * (#1725): its served subset first (ICM Serif, ICM Sans, ICM Modern), then
 * the face under its own name and the face it shares metrics with where a
 * viewer has them and not the subset, then DejaVu Sans for symbols none of
 * them draw.
 */
export const DOCUMENT_TEXT_FACE_FONT_FAMILIES: Readonly<
  Record<DocumentTextFace, string>
> = {
  serif: SERIF_FONT_FAMILY,
  sans: "'ICM Sans','Liberation Sans',Arial,Helvetica,'DejaVu Sans',sans-serif",
  "latin-modern":
    "'ICM Modern','Latin Modern Roman','LM Roman 10','DejaVu Sans',serif",
};
