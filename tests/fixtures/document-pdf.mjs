// Minimal in-memory PDF. The predefined Chinese encoding exercises the bundled
// CMaps. A null page contains an inline grayscale image and no text layer.
export function documentPdf(pages) {
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count " + pages.length + " /Kids [" + pages.map((_, i) => (4 + 2 * i) + " 0 R").join(" ") + "] >>",
    "<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H " +
      "/DescendantFonts [<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light " +
      "/FontDescriptor << /Type /FontDescriptor /FontName /STSong-Light /Flags 4 /FontBBox [0 -200 1000 850] " +
      "/ItalicAngle 0 /Ascent 850 /Descent -200 /CapHeight 750 /StemV 80 >> " +
      "/CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> >>] >>",
  ];
  for (const page of pages) {
    const content = page === null
      ? "q 100 0 0 100 20 20 cm BI /W 1 /H 1 /BPC 8 /CS /G /F /AHx ID 80> EI Q"
      : "BT /F1 14 Tf 20 150 Td <" + Buffer.from(page, "utf16le").swap16().toString("hex") + "> Tj ET";
    objects.push("<< /Type /Page /Parent 2 0 R /MediaBox [0 0 400 200] /Resources << /Font << /F1 3 0 R >> >> " +
      "/Contents " + (objects.length + 2) + " 0 R >>");
    objects.push("<< /Length " + content.length + " >>\nstream\n" + content + "\nendstream");
  }

  let source = "%PDF-1.5\n";
  const offsets = ["0000000000 65535 f "];
  for (const object of objects) {
    const number = offsets.length;
    offsets.push(String(source.length).padStart(10, "0") + " 00000 n ");
    source += number + " 0 obj\n" + object + "\nendobj\n";
  }
  const trailer = "xref\n0 " + offsets.length + "\n" + offsets.join("\n") +
    "\ntrailer\n<< /Size " + offsets.length + " /Root 1 0 R >>\nstartxref\n" + source.length + "\n%%EOF\n";
  return Buffer.from(source + trailer, "ascii");
}
