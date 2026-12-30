// Sancho Rossi — construction du fichier GPX : pure (aucun DOM ni stockage), testée.
// Pleine résolution, un <trkseg> par tronçon : pas de lignes droites entre segments
// disjoints, pas de sous-échantillonnage. `marks` = repères exportés en <wpt>.
import { ANNOT_KINDS, annotKind } from "./annotations.js";

function xmlEsc(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" }[c]));
}

export function buildGPX(trail, marks = []) {
  const segs = trail.segments || [trail.track];
  // Altitudes incluses seulement si relevées point par point (GPX importés)
  const eles = trail.eles && trail.eles.length === (trail.track || segs.flat()).length ? trail.eles : null;
  let k = 0;
  const segXml = segs
    .map(
      (seg) =>
        "    <trkseg>\n" +
        seg
          .map(([lat, lon]) => {
            const e = eles ? `<ele>${Math.round(eles[k++])}</ele>` : "";
            return `      <trkpt lat="${lat}" lon="${lon}">${e}</trkpt>`;
          })
          .join("\n") +
        "\n    </trkseg>"
    )
    .join("\n");
  const wptXml = marks
    .map((m) => {
      const k = ANNOT_KINDS[m.kind] ? m.kind : "note";
      const label = annotKind(k).emoji + " " + annotKind(k).label;
      const ele = m.ele != null ? `<ele>${Math.round(m.ele)}</ele>` : "";
      const desc = m.note ? `<desc>${xmlEsc(m.note)}</desc>` : "";
      return `  <wpt lat="${m.lat}" lon="${m.lon}">${ele}<name>${xmlEsc(label)}</name>${desc}<sym>${k}</sym></wpt>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Sancho Rossi" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>${xmlEsc(trail.name)}</name></metadata>
${wptXml ? wptXml + "\n" : ""}  <trk>
    <name>${xmlEsc(trail.name)}</name>
${segXml}
  </trk>
</gpx>`;
}

// Trace réellement parcourue : horodatée, un <trkseg> par tronçon (les trous restent des trous).
export function buildRecordedGPX(name, segments) {
  const segXml = segments
    .map((seg) => "    <trkseg>\n" + seg.map((p) =>
      `      <trkpt lat="${p.lat}" lon="${p.lon}">${p.ele != null ? `<ele>${p.ele}</ele>` : ""}<time>${new Date(p.t).toISOString()}</time></trkpt>`
    ).join("\n") + "\n    </trkseg>")
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<gpx version="1.1" creator="Sancho Rossi" xmlns="http://www.topografix.com/GPX/1/1">
  <metadata><name>${xmlEsc(name)}</name></metadata>
  <trk>
    <name>${xmlEsc(name)}</name>
${segXml}
  </trk>
</gpx>`;
}

// Relit une trace écrite par buildRecordedGPX : mêmes points, mêmes tronçons (`g: 1` en tête).
export function readRecordedGPX(xml) {
  return [...xml.matchAll(/<trkseg>([\s\S]*?)<\/trkseg>/g)].flatMap(([, seg]) =>
    [...seg.matchAll(/<trkpt lat="([^"]+)" lon="([^"]+)">(?:<ele>([^<]*)<\/ele>)?<time>([^<]*)<\/time>/g)]
      .map(([, lat, lon, ele, time], i) => ({
        t: Date.parse(time), lat: +lat, lon: +lon, ele: ele == null ? null : +ele, acc: null, g: i ? 0 : 1,
      })))
    .filter((p) => Number.isFinite(p.t) && Number.isFinite(p.lat) && Number.isFinite(p.lon));
}
