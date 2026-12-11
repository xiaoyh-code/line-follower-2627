// Metres in the MuJoCo frame. +X is downstream, +Y points to the review bank.
export const layout = Object.freeze({
  scale: 0.36, beltZ: 0.640, inletX: -0.87, flipX: -0.68, pivotZ: 0.66543335,
  scanX: -0.12, pusherX: 0.25, pickupX: 0.80, holdX: 1.10, rejectY: -0.30,
  rejectDropX: 0.88, rejectEndX: 1.10, bufferY: 0.32,
  bufferX: Array.from({length:10}, (_,i)=>-0.65+0.16*i),
  upsideDownOffset: 0.36*0.14129645, cameraDistance: 0.45, fieldWidth: 0.22,
  calibrationSites: ["cal_0","cal_1","cal_2","cal_3"],
  cameraNames: ["top","oblique","bottom"],
});
