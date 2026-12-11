// Shell-only raster masks and reference projections come from the simulator.
// No dimensions or class labels are read from the crab asset by this module.
const REFERENCE_MM = 50;
const SPECIES_VOTES = ["red_king", "snow", "other"];
const METRICS = ["width", "length"];
const MAX_DISAGREEMENT_MM = 2;
const MIN_FRAMES = 5;
const MAX_FRAMES = 10;

function median(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Four known corners give the eight parameters of the image-to-plane map.
function planeTransform(corners) {
  if (!Array.isArray(corners) || corners.length !== 4 ||
      !corners.every(p => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite))) return null;
  const turns = corners.map(([x, y], i) => {
    const [x1, y1] = corners[(i + 1) % 4];
    const [x2, y2] = corners[(i + 2) % 4];
    return (x1 - x) * (y2 - y1) - (y1 - y) * (x2 - x1);
  });
  if (!turns.every(t => t > 1e-5) && !turns.every(t => t < -1e-5)) return null;
  const world = [[0, 0], [REFERENCE_MM, 0], [REFERENCE_MM, REFERENCE_MM], [0, REFERENCE_MM]];
  const rows = corners.flatMap(([x, y], i) => {
    const [u, v] = world[i];
    return [[x, y, 1, 0, 0, 0, -x*u, -y*u, u], [0, 0, 0, x, y, 1, -x*v, -y*v, v]];
  });
  for (let col = 0; col < 8; col++) {
    let pivot = col;
    for (let i = col + 1; i < 8; i++) {
      if (Math.abs(rows[i][col]) > Math.abs(rows[pivot][col])) pivot = i;
    }
    if (Math.abs(rows[pivot][col]) < 1e-10) return null;
    [rows[col], rows[pivot]] = [rows[pivot], rows[col]];
    const divisor = rows[col][col];
    for (let k = col; k <= 8; k++) rows[col][k] /= divisor;
    for (let i = 0; i < 8; i++) {
      if (i === col) continue;
      const factor = rows[i][col];
      for (let k = col; k <= 8; k++) rows[i][k] -= factor * rows[col][k];
    }
  }
  return rows.map(row => row[8]);
}

function readSilhouette(mask, corners) {
  const width = mask?.width, height = mask?.height;
  const result = {
    valid: false, error: null, widthMm: null, lengthMm: null, foregroundPixels: 0,
    touchesImageEdge: false, boxPx: null,
    resolutionPx: Number.isInteger(width) && Number.isInteger(height) ? [width, height] : null,
    referenceCornersPx: null
  };
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 2 || height < 2 ||
      ![width * height, width * height * 4].includes(mask?.data?.length)) {
    return {...result, error: "mask_unavailable"};
  }
  const transform = planeTransform(corners);
  if (!transform) return {...result, error: "invalid_reference"};
  result.referenceCornersPx = corners.map(p => [...p]);
  const channels = mask.data.length / (width * height);
  let acrossMin = Infinity, acrossMax = -Infinity, alongMin = Infinity, alongMax = -Infinity;
  let left = width, right = -1, top = height, bottom = -1;
  let singular = false;
  const [a, b, c, d, e, f, g, h] = transform;
  function extend(px, py) {
    const denom = g * px + h * py + 1;
    if (Math.abs(denom) < 1e-9) { singular = true; return; }
    const across = (a * px + b * py + c) / denom;
    const along = (d * px + e * py + f) / denom;
    acrossMin = Math.min(acrossMin, across); acrossMax = Math.max(acrossMax, across);
    alongMin = Math.min(alongMin, along); alongMax = Math.max(alongMax, along);
  }
  // Within one row the planar coordinates are monotone in image x. The first
  // and last foreground pixel bounds therefore determine the row's extrema.
  for (let y = 0; y < height; y++) {
    let first = width, last = -1;
    for (let x = 0, i = y * width * channels; x < width; x++, i += channels) {
      if (mask.data[i] < 128 || (channels === 4 && mask.data[i + 3] < 128)) continue;
      if (x < first) first = x;
      last = x;
      result.foregroundPixels++;
    }
    if (last < 0) continue;
    top = Math.min(top, y); bottom = y;
    left = Math.min(left, first); right = Math.max(right, last);
    for (const py of [y, y + 1]) {
      extend(first, py);
      extend(last + 1, py);
    }
  }
  if (!result.foregroundPixels) return {...result, error: "empty_shell_mask"};
  if (singular || ![acrossMin, acrossMax, alongMin, alongMax].every(Number.isFinite)) return {...result, error: "invalid_projection"};
  result.boxPx = {left, top, right, bottom};
  result.widthMm = acrossMax - acrossMin;
  result.lengthMm = alongMax - alongMin;
  result.touchesImageEdge = left === 0 || right === width - 1 || top === 0 || bottom === height - 1;
  result.valid = !result.touchesImageEdge;
  result.error = result.valid ? null : "shell_touches_frame_edge";
  return result;
}

/** Reduce a synchronized simulator capture to JSON-safe frame evidence. */
export function measureFrame({timeMs, masks = {}, calibration = {}}) {
  return {
    timeMs: Number.isFinite(timeMs) ? timeMs : null,
    bottom: readSilhouette(masks.bottom, calibration.bottom),
    oblique: readSilhouette(masks.oblique, calibration.oblique)
  };
}

function normalizeObservation(input) {
  const vote = value => SPECIES_VOTES.includes(value) ? value : "unknown";
  return {
    appendageCount: [8, 10].includes(input.appendageCount) ? input.appendageCount : null,
    shapeVote: vote(input.shapeVote), spineVote: vote(input.spineVote),
    sex: ["male", "female"].includes(input.sex) ? input.sex : "unknown",
    quality: ["clear", "occluded", "low_confidence"].includes(input.quality) ? input.quality : "unknown"
  };
}

function summarizeCamera(frames, camera, metric) {
  const valid = frames.filter(f => f[camera]?.valid).map(f => f[camera]);
  return {
    validFrames: valid.length, medianMm: median(valid.map(f => f[metric + "Mm"])),
    medianWidthMm: median(valid.map(f => f.widthMm)),
    medianLengthMm: median(valid.map(f => f.lengthMm))
  };
}

function interpretCriteria(obs, votes, measurements, config) {
  const known = Object.values(votes).filter(v => v !== "unknown");
  const conflict = new Set(known).size > 1;
  const suspectedDamagedSnow = obs.appendageCount === 8 && measurements.carapaceLengthWidthRatio > .9 + 1e-9;
  let species = "unknown";
  if (known.length >= 2 && !conflict && !suspectedDamagedSnow) species = known[0];
  let size = "unknown";
  let marginMm = null;
  if (config.valid && measurements.crossCheckUsable) {
    marginMm = measurements.bottom.medianMm - config.thresholdMm;
    if (Math.abs(marginMm) <= config.boundaryMm + 1e-9) size = "boundary";
    else size = marginMm < 0 ? "undersize" : "meets_demo_threshold";
  }
  return {
    species: {result: species, knownVotes: known.length, conflict, suspectedDamagedSnow},
    sex: {result: obs.sex, source: "operator_ventral_flap_observation"},
    size: {result: size, marginMm, source: "simulated_shell_mask_and_projected_reference"}
  };
}

function evidenceDecision(obs, criteria, measurements, framesOK) {
  const review = reason => ({decision: "review", reasons: [reason]});
  const reject = reason => ({decision: "reject", reasons: [reason]});
  if (!framesOK) return review("需要 5 至 10 幀時間遞增嘅同步影像。");
  if (!measurements.crossCheckUsable) return review("未有足夠成對嘅完整背甲輪廓，未能核對兩個視角。");
  if (measurements.differenceMm > MAX_DISAGREEMENT_MM + 1e-9) return review("底視同斜視量度相差超過 2 mm。");
  if (measurements.widthDifferenceMm > MAX_DISAGREEMENT_MM + 1e-9) return review("底視同斜視量得嘅殼寬相差超過 2 mm。");
  if (obs.quality !== "clear") {
    return review({occluded: "操作者標記影像有遮擋。", low_confidence: "操作者標記影像信心不足。", unknown: "待操作者確認影像清晰度。"}[obs.quality]);
  }
  if (criteria.species.suspectedDamagedSnow) {
    return review("可見八隻附肢，背甲長寬比大於 0.9，按斷腳雪蟹例外規則覆核。");
  }
  if (criteria.species.knownVotes < 2) return review("品種有效票不足兩票，請覆核腳數、殼形同棘刺。");
  if (criteria.species.conflict) return review("品種特徵票有衝突。");
  if (criteria.species.result !== "red_king") return reject("一致嘅品種觀察指向其他蟹種。");
  if (obs.sex === "unknown") return review("腹甲性別未確認。");
  if (obs.sex === "female") return reject("腹甲觀察記錄為雌性。");
  if (criteria.size.result === "unknown") return review("請設定有效嘅示範量度門檻同臨界公差。");
  if (criteria.size.result === "boundary") return review("尺寸落入示範門檻嘅臨界範圍。");
  if (criteria.size.result === "undersize") return reject("背甲量度低於示範門檻。");
  return {decision: "release", reasons: ["品種票一致、腹甲觀察為雄性，兩視角尺寸吻合並高於示範門檻。"]};
}

/** Assemble one traceable record. evidence and cameraFiles accept plain JSON metadata. */
export function buildInspection({id, frames = [], profile = {}, observations = {}, cameraFiles = {}, capturedAt, evidence = {}}) {
  const metric = METRICS.includes(profile.metric) ? profile.metric : "width";
  const thresholdMm = Number.isFinite(profile.thresholdMm) ? profile.thresholdMm : null;
  const boundaryMm = Number.isFinite(profile.boundaryMm) ? profile.boundaryMm : null;
  const config = {
    metric, thresholdMm, boundaryMm, kind: "simulation_demo",
    valid: thresholdMm !== null && thresholdMm > 0 && boundaryMm !== null && boundaryMm >= 0 &&
      (profile.metric == null || METRICS.includes(profile.metric))
  };
  const obs = normalizeObservation(observations);
  const votes = {
    appendages: obs.appendageCount === 8 ? "red_king" : obs.appendageCount === 10 ? "snow" : "unknown",
    shellShape: obs.shapeVote, spineDensity: obs.spineVote
  };
  const bottom = summarizeCamera(frames, "bottom", metric);
  const oblique = summarizeCamera(frames, "oblique", metric);
  const paired = frames.filter(f => f.bottom?.valid && f.oblique?.valid);
  const differences = paired.map(f => Math.abs(f.bottom[metric + "Mm"] - f.oblique[metric + "Mm"]));
  const measurements = {
    source: "rasterized_carapace_mesh_mask", calibration: "projected_reference_plane_homography",
    referenceSquareMm: REFERENCE_MM, measuredExtent: "axis_aligned_projected_shell_with_spines",
    widthAxis: "first_reference_edge", lengthAxis: "second_reference_edge", metric,
    bottom, oblique, pairedFrames: paired.length,
    crossCheckUsable: paired.length >= MIN_FRAMES && paired.length > frames.length / 2,
    differenceMm: median(differences), discrepancyLimitMm: MAX_DISAGREEMENT_MM,
    widthDifferenceMm: median(paired.map(f => Math.abs(f.bottom.widthMm - f.oblique.widthMm))),
    discrepancyStatistic: "median_absolute_difference_across_valid_synchronized_frames",
    carapaceLengthWidthRatio: median(frames.filter(f => f.bottom?.valid && f.bottom.widthMm > 0)
      .map(f => f.bottom.lengthMm / f.bottom.widthMm))
  };
  const framesOK = frames.length >= MIN_FRAMES && frames.length <= MAX_FRAMES &&
    frames.every((f, i) => Number.isFinite(f.timeMs) && (!i || f.timeMs > frames[i - 1].timeMs));
  const criteria = interpretCriteria(obs, votes, measurements, config);
  const {decision, reasons} = evidenceDecision(obs, criteria, measurements, framesOK);
  return {
    schemaVersion: 1, id, capturedAt: capturedAt ?? new Date().toISOString(), cameraFiles, evidence,
    mode: "B", profile: config, frameCount: frames.length, frames,
    observations: obs, speciesVotes: votes, criteria,
    observationSource: "operator_image_annotation",
    confidence: {source: "operator_image_quality_assessment", quality: obs.quality, calibratedProbability: null},
    policy: {species: "at_least_two_concordant_and_no_conflicting_votes", damagedSnowCrabGuard: "eight_visible_and_shell_length_divided_by_width_above_0.9", guardStatus: "proposal_not_validated"},
    measurements, decision, reasons, finalDecision: decision === "review" ? null : decision, reviewEvents: []
  };
}

/** Resolve a waiting item while preserving the original recommendation and evidence. */
export function reviewInspection(record, {decision, operator, note = "", decidedAt = new Date().toISOString()}) {
  if (record.decision !== "review" || !["release", "reject"].includes(decision)) {
    throw new Error("Only a queued review can be released or rejected.");
  }
  if (typeof operator !== "string" || !operator.trim()) throw new Error("Operator identity is required.");
  if (typeof decidedAt !== "string" || !Number.isFinite(Date.parse(decidedAt))) throw new Error("Invalid review timestamp.");
  const event = {decision, operator: operator.trim(), note: String(note).trim(), decidedAt};
  if (record.finalDecision) {
    const previous = record.reviewEvents?.at(-1);
    if (previous && previous.decision === decision && previous.operator === event.operator && previous.note === event.note) return record;
    throw new Error("This review has already been decided.");
  }
  return {...record, finalDecision: decision, reviewEvents: [...(record.reviewEvents || []), event]};
}
