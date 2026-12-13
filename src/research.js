// Sentences about the author's study, filled at runtime from data/research.json, which
// pipeline/research_numbers.py writes from results/QA/corrected_threshold/. No research number is typed here.
import { getJSON } from './common.js';

let cached;
export async function research() {
  if (!cached) cached = getJSON('research.json');
  return cached;
}

const n0 = (v) => Number(v).toLocaleString('en-US', { maximumFractionDigits: 0 });
const n1 = (v) => Number(v).toLocaleString('en-US', { maximumFractionDigits: 1, minimumFractionDigits: 0 });
const n2 = (v) => Number(v).toFixed(2);
// one decimal always, with a true minus sign, for differences in percentage points
const p1 = (v) => (Number(v) < 0 ? '−' : '') + Math.abs(Number(v)).toFixed(1);

export function facts(r) {
  const L = r.levels, S = r.spikes, D = r.drainage_km2;
  return {
    gauges: `${r.n_gauges} USGS gauges with long-term turbidity sensors, on rivers draining ${n0(D.min)} to ${n0(D.max)} km² (median ${n0(D.median)} km²)`,
    levels: `Typical turbidity, after adjusting for river flow, was about the same after fire as before: the average ratio was ${n2(L.ratio)} (95% interval ${n2(L.ci95[0])} to ${n2(L.ci95[1])}), where 1 means no change. Gauge by gauge the ratio ranged from ${n2(L.per_gauge_min)} to ${n2(L.per_gauge_max)}, and it was above 1 at ${L.gauges_above_1} of the ${r.n_gauges}.`,
    spikes: `Spike days are days far muddier than flow and weather predict, using a cutoff set on held-out data so that about ${n1(S.reference_pct)}% of ordinary days cross it. In the two years after fire, ${n1(S.postfire_0_2yr_pct)}% of days crossed it. That sounds like a rise, but fake fire dates placed at random gave ${n1(S.placebo_mean_0_2yr_pct)}% on average (${S.placebo_n} trials), and the average change per gauge, ${p1(S.mean_change_pts)} percentage points (95% interval ${p1(S.ci95_pts[0])} to ${p1(S.ci95_pts[1])}), includes zero. Spike days were more common after fire at ${S.gauges_up} of the ${r.n_gauges} gauges and less common at the others.`,
    concentrated: `Most post-fire spike days came from a few basins: the top three gauges had ${n0(S.top3_share_of_spike_days)}% of the post-fire spike days but only ${n0(S.top3_share_of_postfire_days)}% of the post-fire days.`,
    power: `With ${r.n_gauges} gauges, the study had a good chance of detecting a rise of about ${p1(S.mde_pts)} percentage points or more. A smaller effect could be there without showing up.`,
    lesson: `An earlier version set the spike cutoff on the same days it was then judged on. Tested on days it had not seen, that cutoff flagged ${n1(r.lesson.heldout_days_over_old_threshold_pct)}% of ordinary days instead of the intended ${n1(r.lesson.intended_pct)}%, so ordinary days looked like fire spikes. On held-out days the model's typical error was about ${n1(r.lesson.heldout_sd_ratio)} times as large as on the days it was fitted to.`,
    classifier: `A model predicting spike days from flow and weather did no better on unseen days when it was also told about fire (area under the curve ${n2(r.classifier.auc_no_fire)} without fire, ${n2(r.classifier.auc_with_fire)} with it).`,
    status: r.source.status,
  };
}
