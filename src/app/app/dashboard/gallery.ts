// Share the same margins and card sizes across the two desktop galleries.
// The sidebar can collapse, so let the available space decide the column count.
export const desktopGallery = "mx-auto w-[92%] max-w-[80rem] py-8 [contain:inline-size]";
export const desktopCardGrid =
  "grid grid-cols-[repeat(auto-fill,minmax(min(100%,12.25rem),1fr))] gap-6 xl:gap-8";
export const webCardGrid = "grid grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 2xl:grid-cols-5 gap-4 sm:gap-6";
