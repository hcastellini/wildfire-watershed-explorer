# MODEL.md: the science behind "What happens downstream when a watershed burns?"

This file documents every equation, input, coefficient and source used in the app. It was written before any app code. Every number the app shows comes from one of the steps below, and the app's "i" buttons quote the plain-words version of each step.

**What this is.** A teaching tool that chains together simple, published models so a visitor can follow cause and effect from a burned hillslope to a river, a water plant and fish. **What this is not.** A forecast. Each link in the chain has large, known errors, and the errors multiply. The app therefore shows ranges (low to high), never single precise numbers, and every card says what drives its uncertainty.

Status labels used below:
- **Peer-reviewed**: journal article.
- **Agency report**: USDA, USGS, EPA, Health Canada or state agency publication (reviewed under agency rules, not journal peer review).
- **Preliminary**: conference poster, presentation or abstract. Shown in the app with the word "preliminary".
- **Assumption**: a choice made for this app where no published value fits. Listed in the "Assumptions" table at the end and flagged in the app.

---

## The chain at a glance

```
1 Burn  ->  2 Hillslope erosion (RUSLE)  ->  3 Sediment to stream and downstream (InVEST SDR + NHDPlus flow)
                                           ->  4 First-storm debris-flow likelihood (Staley et al. 2017, small basins only)
3 -> 5 Water supply: treatment difficulty      3 -> 6 Fish stress (Newcombe & Jensen 1996)
7 Recovery: years-since-fire slider (0 to 20) changes step 2 (and so 3 to 6) and the burn severity in step 4
Checks: burned-plot erosion (2b), USGS post-fire sediment samples (3c), official USGS debris-flow assessments (4b),
        downstream turbidity after High Park and Holiday Farm (Part 2 and 2b). Concentrations past 100,000 mg/L are not shown (3d).
```

Units: erosion in tonnes per hectare per year (t/ha/yr; 1 t/ha = 1 Mg/ha = 0.1 kg/m²). Sediment loads in tonnes. Concentrations in milligrams per liter (mg/L). Turbidity in NTU/FNU (treated as equivalent here).

---

## Step 1. Burn

**Plain words.** You draw where the fire burned and choose how hot it burned. Or you load a real past fire, mapped from satellites.

**Inputs.**
- A drawn polygon (Terra Draw) plus a severity choice: low, moderate, high, or mixed.
- Or a real fire: MTBS (Monitoring Trends in Burn Severity) thematic burn severity (classes 1 unburned to low, 2 low, 3 moderate, 4 high, 5 increased greenness, 6 no data) and dNBR, 30 m. Source: Eidenshink et al. 2007 (peer-reviewed); MTBS data (USGS/USFS, public domain).

**Rules.**
- Only burnable land cover can burn: NLCD forest (41, 42, 43), shrub (51, 52), grassland (71, 72), pasture (81), woody and herbaceous wetlands (90, 95). Water, developed, barren, ice and crops do not change.
- "Mixed" severity: the app spreads low, moderate and high severity across the drawn area in the same proportions MTBS mapped for the real showcase fire in that watershed, using a smooth random pattern. The proportions are real; the pattern is illustrative (Assumption A1).
- dNBR for a drawn fire (needed only for step 4) uses the class ranges of Key & Benson 2006 (agency report, FIREMON): low 100 to 269, moderate 270 to 659, high 660 and up (capped at 1000 here). The low and high ends of each class give the low and high ends of the step 4 range.

**Limits.**
- MTBS maps vegetation burn severity from satellites. Erosion responds most to soil burn severity (loss of ground cover, water repellency), which field teams map after fires (Parsons et al. 2010, agency report). The two usually agree in pattern but not class for class.
- Real fires are patchy at scales finer than a hand-drawn polygon.

---

## Step 2. Hillslope erosion before and after the fire (RUSLE)

**Plain words.** Soil loss from a hillslope depends on how hard it rains (R), how easily the soil washes away (K), how long and steep the slope is (LS), and how well the ground is covered (C). Fire burns off the litter and plants that cover the soil, so C goes up, and erosion goes up with it.

**Equation** (Renard et al. 1997, agency report; Wischmeier & Smith 1978, agency report):

```
A = R x K x LS x C        (P, the support-practice factor, = 1 on wildland)
```

A = average annual soil loss (t/ha/yr). Computed per 30 m pixel.

**Inputs and sources.**

| Factor | Source data | Method |
|---|---|---|
| R, rainfall erosivity (MJ mm ha⁻¹ h⁻¹ yr⁻¹) | Wieczorek et al. 2018, select attributes for NHDPlus V2 catchments, `CAT_RF7100` (catchment-mean R from PRISM 1971–2000; agency data release, doi:10.5066/F7765D7V). One value per NHDPlus catchment. | Converted from US units with x 17.02 (Renard et al. 1997). |
| K, soil erodibility (t ha h ha⁻¹ MJ⁻¹ mm⁻¹) | Current SSURGO (USDA NRCS Soil Data Access, queried December 2026): K factor of the uppermost horizon with a value (`kffact`), averaged over map-unit components by percent; gNATSGO 2020 as fallback (not needed: SSURGO covered 100% of all four watersheds) | Converted from US units with x 0.1317 (Renard et al. 1997). Rock outcrop and water have no K, so no erosion. |
| LS, slope length and steepness (unitless) | USGS 3DEP 1 arc-second DEM (about 30 m) | InVEST SDR formulation: Desmet & Govers (1996) 2-D slope length using upslope area, McCool et al. (1987) slope factor: S = 10.8 sin θ + 0.03 where slope < 9%, S = 16.8 sin θ − 0.50 where slope ≥ 9%. Slope-length exponent m = 0.2 / 0.3 / 0.4 / 0.5 for slope ≤1 / 3.5 / 5 / 9%, and β/(1+β) above 9% with β = (sin θ / 0.0896) / (3 sin^0.8 θ + 0.56). L capped at 122 (InVEST default). Followed line by line from `natcap/invest` `sdr.py` `_calculate_ls_factor` (Apache-2.0). |
| C, cover-management (unitless) before the fire | NLCD land cover | Table below (Wischmeier & Smith 1978, Tables 10 and 11). |
| C after the fire | Ground cover left after the fire, by severity and years since fire (step 7) | Wischmeier & Smith 1978, Table 10, "no appreciable canopy" row, interpolated by percent ground cover. |

**Baseline C by NLCD class.** Low and high values give the range.

| NLCD class | C low | C high | Source |
|---|---|---|---|
| 41, 42, 43 forest, moist (Oregon Cascades) | 0.0001 | 0.001 | W&S 1978 Table 11: canopy 75 to 100%, duff 90 to 100% |
| 41, 42, 43 forest, dry (Colorado Front Range, Sangre de Cristo) | 0.002 | 0.009 | W&S 1978 Table 11: canopy 20 to 70%, duff 40 to 85% |
| 51, 52 shrub | 0.012 | 0.041 | W&S 1978 Table 10: brush, 50% canopy, 80% ground cover (G to W column) |
| 71, 72 grassland; 81 pasture | 0.003 | 0.013 | W&S 1978 Table 10: no canopy, 80 to 95% ground cover, G column |
| 90, 95 wetlands | 0.003 | 0.013 | Assumption A2: treated like dense grass cover |
| 21 developed, open space | 0.003 | 0.013 | Assumption A2: lawn treated like dense grass cover |
| 22, 23, 24 developed | 0 | 0.003 | Assumption A2: mostly paved |
| 31 barren | 0.1 | 0.45 | W&S 1978 Table 10, 0 to 40% cover; most barren pixels are rock with K = 0 |
| 82 crops | 0.1 | 0.3 | Assumption A2: typical row-crop range; not burnable here |
| 11 water, 12 ice | 0 | 0 | no soil erosion |

**C after fire.** W&S 1978 Table 10, "no appreciable canopy", by percent ground cover:

| Ground cover (%) | 0 | 20 | 40 | 60 | 80 | 95+ |
|---|---|---|---|---|---|---|
| C, G column (grass, duff, litter at the surface) | 0.45 | 0.20 | 0.10 | 0.042 | 0.013 | 0.003 |
| C, W column (broadleaf herbs, undecayed residue) | 0.45 | 0.24 | 0.15 | 0.091 | 0.043 | 0.011 |

Interpolated log-linearly between columns. The G column gives the low end, the W column the high end. The handbook itself directs users to Table 10 "where woodlands are being grazed, harvested, or burned" (Table 11, footnote 1). Burned pixels never get a C below their pre-fire C.

Ground cover right after the fire comes from Colorado Front Range plots (Benavides-Solorio & MacDonald 2005, peer-reviewed): bare soil over 90% after high severity, 50 to 60% after moderate, under 30% after low. Step 7 describes how it recovers.

**Limits** (shown in the erosion card's "i").
- RUSLE predicts sheet and rill erosion only. After fires, much of the sediment can come from gullies, channel scour, dry ravel and debris flows, which RUSLE leaves out (Moody & Martin 2009, peer-reviewed). Estimates for big storms are probably low.
- Tested on post-fire plots in the Colorado Front Range, RUSLE matched measured sediment yields poorly (R² = 0.16) and tended to over-predict small yields and under-predict large ones (Larsen & MacDonald 2007, peer-reviewed). Treat the range as an order-of-magnitude guide.
- RUSLE does not include soil water repellency or ash sealing, which raise runoff after fire.
- The R factor for the Pacific Northwest is uncertain because much of the rain falls as long, low-intensity winter storms and snow (Renard et al. 1997).
- **Uncertainty driver shown in the app:** the C value after fire (ground cover left), then K and R.

**Heat layer.** The app paints A for every pixel in the watershed (before), and for the burn the after-fire A, on a colorblind-safe sequential scale (viridis-like), log scaled.

---

### 2b. Test: RUSLE calibrated to burned-plot measurements (December 2026)

**Why.** Standard RUSLE runs several times above what silt fences caught on burned hillslopes, yet the downstream checks for High Park and Holiday Farm land in the measured range. That suggests too-high hillslope erosion is offsetting too-low delivery. This test calibrates hillslope erosion to the plots, switches delivery to the burned-landscape connectivity, and asks whether the chain still lands in range downstream.

**Plot data** (`pipeline/calibration/postfire_plots.csv`, 41 rows, with page numbers). Untreated control plots and silt-fence hillslopes, by fire, severity and year since fire:
- Dry forest (Colorado Front Range): Bobcat, Lower Flowers, Dadd Bennett, Crosier Mountain and Hourglass (Benavides-Solorio & MacDonald 2005, pp. 465–466; Wagenbrenner et al. 2006, p. 2999) and Hayman (Robichaud et al. 2013, Table 5, p. 83). No New Mexico plots were found.
- Moist forest (Idaho, Washington, Oregon east of the Cascades, Montana): Hot Creek, Myrtle Creek and School (Robichaud et al. 2013, pp. 84–85), and Twin Lakes, North Twenty-five and Valley Complex (Robichaud et al. 2008, Table V, p. 167). No western Cascades plots exist in these sources.
- Values below the detection limit are kept as censored (at the limit).

**Model at each plot** (`pipeline/calibrate_c.py`): R from the same Wieczorek et al. (2018) catchment table the app uses (via the NLDI position of the plot), K from SSURGO through Soil Data Access (map-unit weighted surface K within about 500 m), LS from the plot's own slope and length (McCool S; L = (λ/22.13)^m with m = β/(1+β)), C = the app's post-fire C (geometric mean of the low and high values). Plot locations and geometry are in `pipeline/calibration/plot_sites.csv`; approximate locations are flagged.

**Calibration.** One multiplier s per region: C_cal = max(C_before, s × C_after). Fitted in log space on the first two years after fire (app years 0 and 1), each fire weighted equally. Validation is leave-one-fire-out: each fire is predicted with s fitted on the others, and the range of those held-out s values is the low-to-high range used for the calibrated chain. Delivery: SDR from the burned-landscape connectivity (`ici`) for both ends.

**Results on held-out fires** (`work/calibration/report.json`; median of model ÷ measured):

| Region | s (held-out range) | Standard RUSLE, years 0–1 | Calibrated, years 0–1 | Years 2 and later: standard → calibrated |
|---|---|---|---|---|
| Dry (5 fires, 15 plot groups) | 0.053 (0.028–0.12) | 5.8× high, 33% within 3× | 0.34×, single plots off by a median factor of 7.7, 27% within 3×, 60% within 10× | 12.5× → 0.4× |
| Moist (6 fires, 12 plot groups) | 0.062 (0.040–0.11) | 12× high, 17% within 3× | 0.72×, off by a median factor of 5.5, 33% within 3×, 58% within 10× | 207× → 19× |

Calibration removes the average bias but not the scatter (a factor of about 5 to 8 for single plots), in line with Larsen & MacDonald (2007). In moist forests the recovery curve is too slow after the first year.

**Downstream test.** Pass rules were written in `work/calibration/preregistered_checks.md` before the run: the calibrated chain becomes the app default only if the modeled storm turbidity added at the town overlaps the measured range for both fires (24 mm/h, year 0, MTBS severity). Results (`pipeline/downstream_check.py` → `work/calibration/downstream_check.json`):

| Fire, town | Measured | Standard RUSLE | Calibrated + burned delivery |
|---|---|---|---|
| High Park, Fort Collins | 276 to over 4,200 NTU | 376–2,162 (pass) | 26–185 (fail) |
| Holiday Farm, Eugene-Springfield | about 50–500 NTU | 45–376 (pass) | 10–43 (fail) |

**Decision.** The calibrated chain fails both checks, so standard RUSLE stays the default, with its warning. The erosion "i" dialog shows both versions side by side, read from `public/data/calibration.json` (written by `downstream_check.py`). Likely reason: silt fences catch sheetwash from a few hundred square meters and miss gullies, channel scour, debris flows and ash, which feed rivers after fires. The burned-landscape delivery ratio raises delivery only about 1.5 to 2 times, not enough to offset a C scaled down about 17 times.

**Sensitivity (not part of the decision).** Leaving out the three censored Colorado values (`CAL_DROP_CENSORED=1 python calibrate_c.py`, then `downstream_check.py`) raises the dry s to 0.17 (0.11–0.27), and High Park's calibrated range becomes 145–547 NTU, which would pass. Holiday Farm fails either way (no censored moist values in the fit years). A dry-only calibration is possible but would need its own pre-registered check on a fire not used here.

## Step 3. Sediment to the stream and downstream

**Plain words.** Not all eroded soil reaches a stream. Soil from a slope far from a channel, or behind flat or well-vegetated ground, mostly settles out on the way. The share that does reach a stream is the sediment delivery ratio (SDR). Once in the stream, the extra sediment is spread through the river's water, so the concentration change is extra sediment divided by water flow. As tributaries join, more water dilutes it, and the change shrinks downstream.

### 3a. Delivery from each pixel to the stream (InVEST SDR, precomputed)

Equations (Borselli et al. 2008, peer-reviewed; Vigiak et al. 2012, peer-reviewed; Hamel et al. 2015, peer-reviewed; InVEST User's Guide; followed from `natcap/invest` `sdr.py`):

```
D_up = W̄ x S̄ x √(A_up)                 (upslope: mean C (W), mean slope (S), upslope area)
D_dn = Σ along the flow path to the stream of  d_i / (W_i x S_i)
IC   = log10(D_up / D_dn)               (index of connectivity)
SDR  = SDR_max / (1 + exp((IC_0 − IC) / k))
```

with W = C (floored at 0.001), S = slope in m/m clamped to 0.005 to 1, d_i = flow length through each pixel, and the InVEST defaults SDR_max = 0.8, IC_0 = 0.5, k = 2. Stream pixels (upslope area ≥ 1,000 pixels, about 0.9 km², InVEST default threshold) have SDR = 1. Flow routing uses D8 (one downslope neighbor per pixel; pysheds), not the MFD routing InVEST uses by default.

Delivered sediment from a pixel = A × SDR. The **extra** delivered sediment from a burned pixel = (A_after − A_before) × SDR.

**Precomputed connectivity, two versions (stated limit, and an extension of the spec).** SDR depends on C along flow paths: burning removes ground cover, raises connectivity and so raises SDR. Recomputing IC for every drawn fire needs whole-watershed flow routing, too heavy for a phone. The pipeline therefore precomputes IC twice: at baseline cover (geometric mean of the C range) and with every burnable pixel at first-year high-severity cover (C = 0.375). In the app:

- **Low end of the range:** baseline SDR (connectivity as if the fire had not happened).
- **High end:** IC moved from the baseline toward the fully burned value in proportion to how far the pixel's C has risen on a log scale, f = ln(C_after / C_base) ÷ ln(0.375 / C_base), clamped to 0–1.

The fully burned IC assumes the whole watershed burned, so for a small fire the high end overstates connectivity; the baseline understates it. The true value lies between, which is why both ends are shown.

### 3b. Downstream: dividing by flow

The extra delivered sediment is summed by NHDPlus V2 catchment and routed down the NHDPlus flowline network (no storage or deposition in channels). Where NHDPlus mean flow drops downstream because water is diverted (the Leaburg and Walterville canals on the McKenzie, irrigation ditches on the Poudre, the Las Vegas diversions on the Gallinas), the diverted water takes its share of the sediment: the load passed on is multiplied by Q_downstream ÷ (sum of Q flowing in), capped at 1. At each flowline:

```
Average-year change:   ΔC_avg (mg/L) = ΔLoad (t/yr) × 10⁹ / (Q (m³/s) × 3.156×10⁷ s/yr × 10³ L/m³)
                                     = 0.0317 × ΔLoad / Q
```

Q = NHDPlus V2 EROM mean annual flow (QE_MA, gage-adjusted where available; McKay et al. 2012, agency report).

**Storm pulse.** Rivers carry most sediment in short storm pulses, so the yearly average hides what a water plant or a fish faces. For the chosen first storm (step 4), the app also estimates:

```
Storm erosion:   A_storm = EI_storm × K × LS × C                      (W&S 1978: soil loss per storm ∝ EI)
Storm energy:    e = 0.119 + 0.0873 log10(i)   MJ ha⁻¹ mm⁻¹, i in mm/h; e = 0.283 above 76 mm/h (W&S 1978, metric form)
Design storm:    rain falls at the chosen peak 15-minute intensity i for 30 minutes  (Assumption A3)
                 P = 0.5 h × i,   E = e × P,   I30 = i,   EI_storm = E × I30
Pulse:           ΔC_storm (mg/L) = ΔLoad_storm (t) × 10⁹ / (Q × 86,400 s × 10³ L/m³) = 11.57 × ΔLoad_storm / Q
```

The pulse assumes the storm's extra sediment mixes into one day of average flow (Assumption A4). W&S 1978 (p. 41) warns that RUSLE applied to one storm estimates the average loss for many storms of that size, not the loss from any one storm.

**Reported at three points:** (1) just below the burn: starting from the flowline that carries the largest routed extra load, the app follows the river down to the last flowline where more fire sediment still joins, from its own burned ground or from a burned tributary, so that everything the fire adds has joined (for a fire along a main river this is far down the main stem). Below that point the extra load is only diluted, so concentrations can only fall downstream, and an automated test checks this for every showcase fire and for round fires dropped at nine places in each watershed. A few NHDPlus side channels have no flow estimate; the outlet is moved to the first reach below them that has one, and they are left out of the flow line; (2) the next USGS stream gauge downstream with daily discharge records; (3) the downstream town for the showcase watershed (Census place location snapped to the river). Drinking-water intakes are never mapped.

**How the average is labeled.** ΔC_avg is the extra load spread evenly through an average year. Rivers carry most sediment on a few storm days, so typical days change much less than this average; the app says so next to the number.

**Limits.**
- No in-channel deposition, bank erosion, or trapping in reservoirs. Reservoirs trap much of the sand; the app says so where a reservoir is the reporting point.
- Mean annual flow is a single number; a dry year or a wet year changes the dilution several-fold.
- SDR parameters (k, IC_0, SDR_max) are uncalibrated defaults; calibrated values differ by basin (Hamel et al. 2015).
- **Uncertainty driver shown in the app:** erosion (step 2), SDR, and the flow used for dilution.

---

### 3c. Check: USGS post-fire sediment samples (December 2026)

USGS sampled suspended sediment at 12 post-fire watersheds in water years 2021–2024 (Peterman-Phipps et al. 2026a, data release; 2026b, paper). Three of those gauges sit inside real fires in this app: Gallinas Creek near Montezuma, NM (08380500, Hermit's Peak–Calf Canyon), Little North Santiam River near Mehama, OR (14182500, Beachie Creek) and Gate Creek at Vida, OR (14163000, Holiday Farm). `pipeline/network_check.py` computes the measured median and maximum from the raw CSV and runs the model for the real fire at each gauge (standard and calibrated chains, years 0 and 1, 12 and 24 mm/h). Output: `public/data/measured.json` (shown in the sediment card when the matching real fire is chosen, and in the sediment "i" dialog) and `work/calibration/network_check.json`.

What it shows (December 2026 run): at Gallinas Creek the measured values (median about 2,100 mg/L, highest 21,700) fall inside the standard model's range, and the calibrated chain is far too low. At the two Oregon gauges the measured values (medians 33 and 50 mg/L, highest about 520 and 660) are close to the standard model's year-1, 12 mm/h numbers, while its 24 mm/h, year-0 numbers are well above anything sampled. The samples are total sediment from whatever storms happened one to four years after the fire, so this checks the size of the numbers, not any one storm. This check was not used for the calibration decision. These basins are also the planned independent test set for the research classifier (roadmap), so they must not be used to tune it.

### 3d. Where the model stops: "beyond what this model can estimate"

Where the sediment the fire adds on a storm day reaches 100,000 mg/L, the app shows "beyond what this model can estimate" in place of the number (both ends beyond), or "X or more" with a note (only the high end beyond). The same test, applied to the sediment value, replaces turbidity at the town. Treatment and fish levels are already at their top class there. The threshold (`BEYOND_MGL` in `src/model/core.js`) is several times the muddiest samples measured in post-fire perennial streams (21,700 mg/L at Gallinas Creek in 2023, the highest in the USGS post-fire network data; Peterman-Phipps et al. 2026a, b) and in the range of hyperconcentrated flow and mudflow measured in a burned ephemeral channel (Malmon et al. 2007). A test checks that the threshold stays at least three times the muddiest sample in `measured.json`.

## Step 4. First-storm debris-flow likelihood (small basins only)

**Plain words.** In the first two years after a fire, short bursts of intense rain on steep, severely burned slopes can turn runoff into a debris flow: a fast slurry of mud, rocks and logs. USGS estimates the chance for each small drainage with a statistical model built from more than 1,500 observed post-fire storms.

**Equation** (Staley et al. 2016, agency report, OFR 2016-1106, Table 1; Staley et al. 2017, peer-reviewed; the "M1" model used in USGS emergency assessments and in USGS pfdf):

```
x = β + C1·X1·R + C2·X2·R + C3·X3·R
P = eˣ / (1 + eˣ)
```

| Duration | β | C1 | C2 | C3 |
|---|---|---|---|---|
| 15 min (used in the app) | −3.63 | 0.41 | 0.67 | 0.70 |
| 30 min | −3.61 | 0.26 | 0.39 | 0.50 |
| 60 min | −3.21 | 0.17 | 0.20 | 0.22 |

- X1 = proportion of the upslope area burned at moderate or high severity **and** with slope ≥ 23°.
- X2 = average dNBR of the upslope area ÷ 1,000.
- X3 = average soil KF-factor of the upslope area (USGS uses STATSGO KF; the app uses gNATSGO/SSURGO kffact).
- R = peak 15-minute rainfall accumulation (mm) = peak 15-minute intensity (mm/h) × 0.25 h.

**Where it applies.** The model's database covered drainage areas of 0.2 to 8 km² within two years of fire (Staley et al. 2016). The app computes P only at stream pixels whose upslope area is 0.2 to 8 km² and whose upslope area includes burned ground. Everywhere else the card says "model does not apply here".

**Later years (Assumption A9; changed December 13, 2026, was "0 to 2 years only").** Graber et al. (2026, Geosphere, doi:10.1130/GES02936.1) extend M1 to later years by recomputing it with normalized burn ratio remeasured from new satellite images as the burned area recovers. The app has no later images, so it stands in for them with the ground-cover curves of step 7. Each severity class's dNBR range (and so X2) is multiplied by the share of that class's first-season bare soil that is still bare:

```
scale(class, t) = bare(class, t) / bare(class, first season)      (MTBS unburned-to-low uses the low curve)
X2(t) = upslope mean of scale × dNBR
X1(t) counts a moderate or high pixel by the share of its class's scaled dNBR range still at 270 or more
      (the moderate threshold): all of it in the first season, falling smoothly as plants return
```

When every class present has its scaled midpoint below 100 (the unburned range of Key & Benson 2006), the card says the model no longer applies. Years 1 and 2 are inside the model's data range but with a recovery-scaled severity, as in Graber et al.; years past 2 are labeled a rough extension. For scale, Hoch et al. (2021, JGR Earth Surface, doi:10.1029/2021JF006374) found that three years after a fire a 10- to 25-year storm was needed to trigger debris flows. The official USGS comparison is shown only for year 0.

**Storm choices** (peak 15-minute intensity): 12, 24, 36, 48 and 72 mm/h. Where NOAA Atlas 14 covers the watershed (Colorado, New Mexico), the app gives the approximate recurrence interval for that intensity at the watershed center from the PFDS partial-duration table (Assumption A5: one location per watershed). Atlas 14 does not cover Oregon. For scale: the 1-year 15-minute intensity is about 39 mm/h at the Poudre watershed center and 59 mm/h at the Gallinas, so the smaller choices are frequent storms there.

**Drainages evaluated.** The largest drainages of 8 km² or less: pixels with upslope area 0.2 to 8 km² whose downstream neighbor drains more than 8 km² (or leaves the watershed), and whose upslope area includes burned ground. P is evaluated once per drainage, at its outlet. Unburned ground counts as dNBR 0. For real MTBS fires the app uses the same class ranges as for drawn fires (MTBS class 1, unburned to low, as 0 to 99), because MTBS thematic classes, not continuous dNBR, are shipped with the app.

**Limits.**
- Calibrated on southern California and tested elsewhere in the western US (Staley et al. 2016). Performance in wet Oregon forests is less tested.
- Uses vegetation burn severity (MTBS or the drawn choice) instead of field soil burn severity.
- The likelihood is for a debris flow initiating somewhere in that basin, not its size or where it goes.
- **Uncertainty driver shown in the app:** dNBR (burn severity) and storm intensity.

---

### 4b. Check: official USGS debris-flow hazard assessments (December 2026)

USGS ran the same M1 model for four of the real fires in this app (U.S. Geological Survey 2025, 2020 and 2022 assessment collections on ScienceBase): Holiday Farm, Beachie Creek, Cameron Peak and Hermit's Peak–Calf Canyon. No assessment was found for the 2012 High Park Fire. USGS used BAER soil burn severity (field-checked), its own soil data and its own drainage network, so the inputs are independent of the app's. `pipeline/official_debris.py` keeps the USGS basins of 0.2 to 8 km² inside each watershed and compares them with the app's estimate for the same fire (MTBS severity, year 0). Outputs: `public/data/<watershed>/usgs_debris_<fire>.json` (rings on the sandbox map and a line in the debris card when the real fire is chosen), `public/data/usgs_debris.json` (index and comparison, shown in the debris "i" dialog) and `work/calibration/debris_check.json`.

Results at 24 mm/h (share of drainages with a 50% or higher chance; app range from low to high severity values):

| Fire | App | USGS | Paired drainages: USGS inside the app range / within 10 points |
|---|---|---|---|
| Holiday Farm | 37–61% | 69% | 42% / 75% |
| Beachie Creek | 57–73% | 72% | 55% / 92% |
| Cameron Peak | 17–49% | 20% | 27% / 73% |
| Hermit's Peak–Calf Canyon | 4–29% | 29% | 45% / 77% |

Drainages were paired when their outlets were within 150 m. The share "inside the range" does not depend on the rain rate, because M1 multiplies all three terms by the same rain amount. The app is close to USGS overall. Its range sits a little below USGS for Holiday Farm, and its low end is below USGS for Hermit's Peak–Calf Canyon. The cause was not checked; the burn-severity maps differ (BAER for USGS, MTBS for the app), and so do the soil data and drainage outlets. A test checks that the app numbers in `usgs_debris.json` match the JavaScript engine (within one drainage at the 50% line, from float rounding).

## Step 5. Water supply: treatment difficulty

**Plain words.** Drinking-water plants are designed for the river they normally get. They add a coagulant that clumps particles so they settle and filter out. Treated water must be extremely clear: US rules require filtered water at or below 0.3 NTU in at least 95% of monthly measurements and never above 1 NTU (40 CFR 141.173 and 141.551; EPA, agency rule). When muddy water arrives, a plant needs far more coagulant, its settling basins and filters clog faster, and ash particles are fine and light and settle slowly. Past a point, operators shut the intake and use another source if they have one.

**Conversion from sediment to turbidity.** Turbidity (NTU or FNU) ≈ SSC (mg/L) ÷ 1.35 to 1.75, the range of coefficients in USGS sensor regressions at North Santiam and McKenzie River sites (Bragg et al. 2007, agency report; Anderson 2007, agency report; exponents there are near 1, 0.76 to 1.18). The ratio differs by river and by particle type.

**Level** (from the storm-pulse turbidity added by the fire at the reporting point):

| Level | Fire-added storm turbidity | Why this threshold |
|---|---|---|
| Normal | under 15 NTU | Within the range even direct-filtration plants are designed for; direct filtration is typically limited to source water below 15 NTU (Health Canada 2012, agency guideline). |
| Harder | 15 to 100 NTU | Plants without settling basins struggle; conventional plants need more coagulant. After the High Park Fire, Poudre water at the Fort Collins intake stayed treatable at baseflow but needed about 10 mg/L more alum on average (Hohner et al. 2016, peer-reviewed). |
| Much harder | over 100 NTU | Fort Collins closed its Poudre intake when turbidity passed 100 NTU (Hohner, presentation to California Water Boards, **preliminary**). Post-storm samples of 276 to 4,200 NTU after the High Park Fire could not be treated adequately with conventional treatment, even at high alum doses (Hohner et al. 2016). After the Hermit's Peak–Calf Canyon Fire, ash and debris in the Gallinas River and Bradner reservoir caused high turbidity, treatment delays and Stage IV water restrictions in Las Vegas, NM (NMED 2025, agency presentation). |

Writer et al. (2014, peer-reviewed) is the companion study of 2012 post-storm samples at Fort Collins; the app quotes numbers only from the sources it could read in full (above).

**Limits.**
- The level is for the fire-added turbidity during a storm pulse, on top of whatever the river already carries.
- Real plants differ: pre-sedimentation basins, storage and a second source (Fort Collins had Horsetooth Reservoir) change what "harder" means. Las Vegas, NM had existing treatment and staffing problems that the fire made worse (NMED 2025).
- Dissolved organic carbon and disinfection byproducts also rise after fire (Hohner et al. 2016) and are not modeled.
- **Uncertainty driver shown in the app:** the storm pulse concentration (steps 2 to 3) and the SSC-to-turbidity ratio.

---

## Step 6. River ecosystem: fish stress (rough guide)

**Plain words.** Muddy water stresses fish. Short, mild exposures make them move or stop feeding; long or heavy exposures harm growth, gills and eggs. Newcombe and Jensen combined 80 studies into equations that score the "severity of ill effect" (SEV, 0 to 14) from concentration and how long it lasts.

**Equation** (Newcombe & Jensen 1996, peer-reviewed, Table 3, model 1, juvenile and adult salmonids, particles 0.5 to 250 µm):

```
SEV = 1.0642 + 0.6068 ln(duration, h) + 0.7384 ln(SS, mg/L)
```

Natural logs. The app uses the storm-pulse fire-added concentration and a 24-hour duration (Assumption A4). Salmonids (trout, salmon) live in all four showcase rivers.

| App level | SEV | Newcombe & Jensen category |
|---|---|---|
| Low | under 4 | nil to behavioral effects (alarm, leaving cover, avoidance) |
| Moderate | 4 to 8 | sublethal effects (reduced feeding, physiological stress, habitat degradation) |
| High | 9 and above | lethal and paralethal effects (reduced growth and density, delayed hatching, mortality at the top of the scale) |

**Limits.** Labeled a rough guide in the app. The equations are fit to scattered data and can give SEV above 14. They do not include deposition of fine sediment in spawning gravel, which is often the larger post-fire harm, or ash toxicity and low oxygen.

---

## Step 7. Recovery (years-since-fire slider)

**Plain words.** Plants and fallen needles return, ground cover rises, C falls back toward its pre-fire value, and erosion drops. Wetter forests grow back faster than dry ones.

**Equations.** Bare soil (%) as a function of years since fire t (the slider's "0" is the first post-fire season, computed at t = 0.25 yr):

Dry conifer forest (Colorado Front Range; also used for the Sangre de Cristo Mountains, NM). Regressions from Benavides-Solorio & MacDonald 2005 (Fig. 3, peer-reviewed):

```
high:      bare = 65.9 − 23.6 ln t     (R² = 0.81)
moderate:  bare = 41.2 − 12.5 ln t     (R² = 0.33)
low:       bare = 26.5 − 11.4 ln t     (R² = 0.60)
```

clamped to at most 95 / 60 / 30% (the initial values they report) and at least 0.

Moist conifer forest (Oregon west Cascades). Untreated high-severity plots at the Myrtle Creek (Idaho) and School (Washington) fires had over 40% ground cover after the first post-fire year, over 60% by the second and over 80% by the end of the study (Robichaud et al. 2013, peer-reviewed). The app fits the same log form to those points:

```
high (moist):  bare = 58 − 29 ln t     (fit by this project to Robichaud et al. 2013; Assumption A6)
moderate, low (moist): the dry curves scaled by the ratio moist-high / dry-high at the same t (Assumption A6)
```

Ground cover = 100 − bare soil (rock is counted with cover; a simplification). C after fire then follows the Table 10 interpolation in step 2.

**Return to the pre-fire value (Assumption A8; changed December 13, 2026).** Table 10 describes disturbed ground with no forest floor, so even at full cover (95%) it gives C = 0.003 to 0.011, above undisturbed forest (Table 11: 0.0001 to 0.001). Taking the larger of the two, as the app did before, left burned forest above its pre-fire erosion forever. Now, for land whose pre-fire C is below the full-cover value:

```
C_after = C_before + max(C_table10(cover) − C_table10(95% cover), 0)
```

so C returns exactly to C_before once the ground is covered again. Land whose pre-fire C is higher (shrub, grass) keeps max(C_table10, C_before). The change lowers year-0 results by about 1% and year-1 results by under 3% (High Park story numbers); it matters mostly in later years. The calibrated chain of step 2b keeps its documented rule, max(C_before, s × C_after).

**Years past the measurements.** The slider runs from 0 to 20 years. The longest plot records ran about 7 years (Hayman Fire), so later years extend the curves; the app shades that part of the charts and says so on the slider. With these curves, dry-forest high-severity ground reaches 95% cover in about 14 years, moderate in about 18 years and low in about 7; moist-forest high severity in about 6. The dry moderate curve is the weakest fit (R² = 0.33) and falls slowly, which is why moderate patches there take longer than high ones. For comparison, the slow end of the range: at the Hayman Fire (dry ponderosa pine, Colorado) ground cover on untreated plots reached about 60% by the end of the third year and 70% by year seven (Robichaud et al. 2013).

Sediment yields on untreated high-severity plots across four western fires were 0.3 to 7.5 t/ha in the first year, 0.03 to 0.6 in the second, and 0 to 0.4 in the third and fourth (Robichaud et al. 2013). The app's recovery curve should fall at a similar pace (checked in Part 4).

**Limits.** Two curves stand in for many vegetation types. Grass and shrub patches inside a forest fire get the forest curve. Repeat fires, drought and salvage logging slow recovery.

---

## Any watershed in the western US (December 13, 2026)

**Plain words.** Besides the four showcase watersheds, the sandbox can build a watershed for any stream in the 11 western states (Arizona, California, Colorado, Idaho, Montana, Nevada, New Mexico, Oregon, Utah, Washington, Wyoming) that drains 5 to 1,500 km². The browser downloads the same kinds of open data the pipeline uses and runs a JavaScript port of the pipeline's terrain step, then the same model (steps 1 to 7).

**How a picked watershed is built** (`src/model/anywhere.js`, `sources.js`, `build.js`):

1. The nearest NHDPlus flowline to the click (USGS NLDI `comid/position`), its drainage area (NHDPlus `totdasqkm`; outside 5 to 1,500 km² the app asks for another spot), its upstream basin polygon and upstream flowlines (NLDI), the flowline attributes including mean annual flow `qe_ma`, and the NHDPlus catchments (USGS water-data GeoServer).
2. A 30 m UTM grid around the basin with a 1.5 km margin, as in `02_rasters.py`.
3. Elevation: AWS Terrain Tiles (Terrarium encoding, zoom 12, about 30 m in the West, from USGS 3DEP), resampled bilinearly. The showcase watersheds use 3DEP 1 arc-second directly.
4. Land cover: NLCD 2021 from the MRLC coverage service, nearest neighbour. For a real past fire the app switches to the NLCD year before it (2001, 2004, 2006, 2008, 2011, 2013, 2016 or 2019); fires before 2002 use 2001, which shows the land after them.
5. Soils: SSURGO map-unit polygons from Soil Data Access (simplified to about 30 m), rasterized, with the same K rule as `02b_soils.py`. Pixels with no SSURGO polygon get the nearest surveyed map unit; the share is shown in the watershed note. With almost no survey the app refuses the spot.
6. Rainfall erosivity: Wieczorek et al. (2018) `CAT_RF7100` per catchment, shipped as a compressed lookup (`pipeline/05_west_lookups.py`), × 17.02 for SI units.
7. Forest type (Assumption A7): moist forest C and recovery curves if most of the basin lies in a moist EPA Level III ecoregion (Coast Range, Puget Lowland, Willamette Valley, Cascades, Blue Mountains, Northern Rockies, Idaho Batholith, Canadian Rockies, North Cascades, Klamath Mountains), dry otherwise. Shipped as a 0.02° grid.
8. Terrain (`build.js`, a port of `03_terrain.py` and `04_export.py`): depressions filled with Priority-Flood+epsilon (Barnes et al. 2014) instead of pysheds, D8 steepest descent, the outlet snapped to the pixel within 1.5 km whose drainage best matches the NLDI basin, Horn slope, LS, the two connectivity rasters and the same encodings.
9. Past fires: MTBS perimeters (Forest Service EDW, all years) covering at least 0.5 km² of the watershed, and burn severity from the MRLC MTBS annual mosaic for the fire's year, inside its perimeter, as in `02_rasters.py`.
10. Gauges: USGS sites upstream on the network (NLDI) with daily discharge records (USGS Water Data API).

**Check.** On Gallinas Creek, from the pipeline's own inputs, `build.js` reproduces the pipeline's watershed (area overlap above 97%) and its results for the Hermits Peak–Calf Canyon Fire within a few percent (`tests/build.test.js`, run locally because it needs `work/`). Built live from the public services by clicking each showcase gauge (December 13, 2026):

| | Picked in the browser | Showcase (pipeline) |
|---|---|---|
| Gallinas, Hermits Peak–Calf Canyon: burned | 160 km² | 160 km² |
| extra sediment to streams | 9,200 to 48,000 t/yr | 9,400 to 48,000 t/yr |
| highest debris-flow chance | 60 to 85% | 62 to 86% |
| Little North Santiam, Beachie Creek: burned | 270 km² | 260 km² |
| extra sediment to streams | 110,000 to 660,000 t/yr | 120,000 to 670,000 t/yr |
| highest debris-flow chance | 90 to 97% | 90 to 97% |

The differences come from the coarser elevation tiles and a slightly different basin outline (NLDI basin against the pipeline's own delineation).

**What is left out for picked watersheds.** There is no downstream town: results stop at the picked point, and water treatment is read as if a plant drew water there. NOAA Atlas 14 recurrence, the measured sediment and the official USGS debris-flow comparisons are only shown for the showcase watersheds. "Mixed" severity uses the average MTBS shares of the showcase fires.

---

## Step 8. Research context (removed)

**Change, December 13, 2026.** At the author's request the site no longer summarizes his research. The About page now describes the site and the modeling and links to the research repository (https://github.com/hcastellini/postfire-turbidity-western-us) in one line. The research numbers, `public/data/research.json`, `pipeline/research_numbers.py` and the preprint links were removed. Earlier versions are in the git history.

---

## Assumptions (no published value fits; flagged in the app)

| ID | Assumption | Why | Effect if wrong |
|---|---|---|---|
| A1 | "Mixed" severity uses the real fire's severity proportions in a smooth random pattern | Teaching device; real patterns follow fuels, weather and topography | Location of hot spots differs; totals similar |
| A2 | C for wetlands, developed land and crops | Small areas in the showcase watersheds; not burnable except wetlands | Minor |
| A3 | Design storm = 30 minutes of rain at the chosen peak 15-minute intensity | Turns one intensity into storm energy (EI) | Real storms have longer, gentler rain around the peak, adding energy; pulse likely underestimated for long storms, overestimated for very short bursts |
| A4 | Storm sediment mixes into one day of mean annual flow; fish exposure 24 h | Simple, consistent dilution volume | Real pulses last hours (higher peaks) and storm runoff adds water (lower concentrations) |
| A5 | One NOAA Atlas 14 location per watershed for recurrence intervals | Intensities vary little across one showcase watershed compared with other uncertainties | Recurrence label approximate |
| A6 | Moist-forest recovery curve fitted to two fires' plot data; moderate and low curves scaled | Only high-severity plot data found for moist forests | Recovery speed in Oregon could be faster or slower |
| A7 | Picked watersheds use the moist-forest settings when most of the basin is in a wet northwestern or northern Rocky Mountain EPA Level III ecoregion, dry otherwise | The two recovery curves and forest C values come from those two kinds of forest | Transitional forests (east-side Cascades, Sierra Nevada) get one curve or the other |
| A8 | Forest C after fire = C before + Table 10's excess over full cover | Table 10 has no forest floor, so it never returns to undisturbed forest values | Erosion in later years slightly over- or underestimated; first-year results change by about 1% |
| A9 | Debris flows after the first season: dNBR scaled by the share of bare soil still bare | Graber et al. 2026 use remeasured satellite severity; the app has no later images | Likelihood in later years could be off either way; recovery varies with weather |

---

## Data (Part 2, December 2026)

All data are public and were fetched without logins by the scripts in `pipeline/`.

| Layer | Product | Access | Notes |
|---|---|---|---|
| Elevation | USGS 3DEP seamless DEM, 1 arc-second, resampled to 30 m UTM | Microsoft Planetary Computer STAC (`3dep-seamless`) | Bilinear resampling |
| Flow routing | D8 on the filled DEM (pysheds fill, flat resolution); pixels left without a direction and short flow loops re-routed by priority-flood (Barnes et al. 2014) | computed | DEM-derived watershed overlaps the NLDI basin by 97–99% (intersection over union) in all four |
| Soil erodibility K | Current SSURGO map units and components | USDA NRCS Soil Data Access (spatial and tabular queries) | gNATSGO 2020 map-unit keys were partly retired in current SSURGO, so current SSURGO polygons were used |
| Rainfall erosivity R | Wieczorek et al. 2018, `CAT_RF7100` | USGS ScienceBase | Per NHDPlus catchment |
| Land cover | NLCD 2019 (Oregon, New Mexico), NLCD 2011 (Poudre, before the 2012 High Park Fire) | MRLC WCS | Pre-fire year for each showcase fire |
| Burn severity | MTBS thematic burn severity mosaics, by year | MRLC WCS (`mtbs_CONUS_<year>`), clipped to each MTBS perimeter | Classes 1–4 kept |
| Fire perimeters | MTBS burned-area boundaries | USFS Enterprise Data Warehouse | Simplified to 60 m for the browser |
| Streams, catchments, flow | NHDPlus V2 flowlines (EROM mean annual flow `QE_MA`), catchments | USGS NLDI and the USGS water data geoserver | Downstream route from NLDI downstream-main (200 km) |
| Gauges | USGS sites on the network with daily discharge | USGS Water Data APIs (monitoring locations, time-series metadata) | Active = record continues into 2020 or later |
| Rainfall frequency | NOAA Atlas 14 PFDS, partial-duration intensities | NOAA HDSC PFDS | Colorado and New Mexico only |
| Towns | 2023 Census Gazetteer places | US Census Bureau | Point snapped to the nearest downstream-route flowline |

Shipped files per watershed (`public/data/<id>/`): cloud-optimized GeoTIFFs for flow direction (with a steep-slope bit), K×LS, the two IC layers, NLCD, K, NHDPlus catchment index and each showcase fire's MTBS severity; GeoJSON for the basin outline, stream network and fire perimeters; `meta.json` with the grid, catchment R values, gauges, town and rainfall-frequency table. Total for all four watersheds: about 24 MB.

### Showcase watersheds

| App id | Watershed (outlet gauge) | Area (DEM) | Fire(s) | Downstream town | Published coverage |
|---|---|---|---|---|---|
| mckenzie | McKenzie River above Leaburg Canal at Leaburg, OR (14163200) | 2,732 km² | Holiday Farm, 2020 | Eugene–Springfield | Eugene's utility (EWEB) draws from the McKenzie and reports post-fire turbidity and TSS in its State of the Watershed reports (EWEB 2021–2025) |
| santiam | Little North Santiam River near Mehama, OR (14182500) | 288 km² | Beachie Creek, 2020 | Stayton (Salem also draws from the North Santiam) | Pre-fire sediment budgets: Bragg et al. 2007; USFS BAER report (2020); a gauge in the author's research data |
| gallinas | Gallinas Creek near Montezuma, NM (08380500) | 198 km² | Hermit's Peak–Calf Canyon, 2022 | Las Vegas, NM | NMED 2025 (treatment delays, Stage IV restrictions) |
| poudre | Cache la Poudre at mouth of canyon, CO (06752000) | 2,732 km² | High Park 2012, Cameron Peak 2020 | Fort Collins | Hohner et al. 2016; Writer et al. 2014 |

---

## Published ranges for sanity checks (Part 4)

| Quantity | Published range | Source |
|---|---|---|
| Hillslope sediment yield, recent high-severity wildfire, Colorado Front Range | 2 to 10 t/ha/yr (0.2 to 1.0 kg/m²/yr) | Benavides-Solorio & MacDonald 2005 |
| Same, moderate / low severity (means) | 0.2 / 0.05 t/ha/yr | Benavides-Solorio & MacDonald 2005 |
| Untreated high-severity plots, four western fires (CO, ID, WA) | year 1: 0.3 to 7.5; year 2: 0.03 to 0.6; years 3 to 4: 0 to 0.4 t/ha | Robichaud et al. 2013 |
| Post-fire hillslope yields, western US synthesis | mean 82 t/ha (channel measurements mean 240 t/ha), varies by rainfall regime | Moody & Martin 2009 |
| Fort Collins intake water after High Park storms | 276 to over 4,200 NTU | Hohner et al. 2016 |

### First check of the model against measurements (Part 2, real MTBS severity, years-since-fire 0)

Run with `pipeline/reference_model.py` (the Python twin of the browser code).

| Watershed and fire | Model | Measured or reported | Verdict |
|---|---|---|---|
| Poudre, High Park: fire-added storm turbidity at Fort Collins, 24 mm/h storm | about 380 to 2,200 NTU | Post-storm intake samples 276 to over 4,200 NTU (Hohner et al. 2016) | Overlaps |
| McKenzie, Holiday Farm: fire-added storm turbidity at Eugene, 24 mm/h storm | about 45 to 380 NTU | 8 events above 50 FNU in the three years after the fire; one November 2020 storm at 12 times typical turbidity (EWEB State of the Watershed reports) | Low end matches; high end likely too high |
| Front Range, dry forest: hillslope erosion, high severity (median pixel) | 31 to 41 t/ha/yr | 2 to 10 t/ha/yr on plots (Benavides-Solorio & MacDonald 2005) | RUSLE about 3 to 15 times higher |
| Front Range, moderate / low severity (median pixel) | 7 to 12 / 1.6 to 4.6 t/ha/yr | means 0.2 / 0.05 t/ha/yr | RUSLE far higher |
| Oregon, moist forest: high severity (median pixel) | 120 to 250 t/ha/yr | Untreated high-severity plots at four western fires: 0.3 to 7.5 t/ha in year 1 (Robichaud et al. 2013; none in western Oregon) | RUSLE one to two orders higher |

**What this means.** The hillslope step over-predicts compared with silt-fence plots, especially in western Oregon, where the R factor counts long winter rains that erode less than its storm-based formula assumes (Renard et al. 1997) and the volcanic soils absorb water well. The low SDR partly offsets this, which is why the downstream numbers land near what was measured. The app shows the measured plot range next to the RUSLE range on the erosion card and says plainly that RUSLE runs high. A calibration of post-fire C against plot data would bring the hillslope step closer but is a science choice left to the author (see PROGRESS.md).

### How the app was checked (Part 4, December 2026)

- **Browser code against the Python twin.** `tests/engine.test.js` runs the browser engine on the fixtures that `pipeline/export_fixtures.py` writes from `pipeline/reference_model.py` (real fires in each watershed, several years and storms) and requires the same ranges.
- **Sanity tests.** No fire gives no change. Bigger and more severe fires give more erosion. Round fires centered at nine spots in each watershed, with mixed severity, give finite results, and every reporting point and every reach on the path below the burn is at or below the concentration just below the burn.
- **In the browser.** At least three fires in each showcase watershed (drawn, placed and real MTBS perimeters), at desktop width and at phone widths (375 px emulated in the app's built-in browser, 500 px in Chrome), with every control and layer, keyboard use of sliders and dialogs, and the console checked for errors. Severity, storm and years move results in the expected direction. Load takes about 1 to 3 seconds on a recent laptop and 5 to 15 seconds on a slow one.

---

## Open-source projects consulted

- **InVEST SDR** (natcap/invest, Apache-2.0): equations for LS, connectivity index and SDR followed from `src/natcap/invest/sdr/sdr.py` (read on GitHub, 2026-12-12). The app re-implements them in NumPy with pysheds D8 routing instead of running InVEST, to avoid a GDAL-bindings install on this machine.
- **USGS pfdf** (post-fire debris-flow hazard assessment): its source and docs sit behind a browser check on code.usgs.gov that automated tools cannot pass, so the app takes the M1 equations and coefficients directly from Staley et al. 2016 (OFR 2016-1106, Table 1), which pfdf implements.
- **WEPPcloud / wepppy** (rogerlew/wepppy, BSD-3-Clause, reviewed 2026-12-12): a server stack that runs the process-based WEPP model (Fortran) with soil burn severity, climate and soils databases, plus ash transport. Nothing was reused: it needs server compute, not a browser. The app links to WEPPcloud as the tool to use for real post-fire erosion assessments.
- **Priority-flood** (Barnes, Lehman & Mulla 2014, Computers & Geosciences 62, 117–127): the algorithm used to route flow across flats and break loops, re-implemented in NumPy/Numba.

---

## References

- Anderson, C.W. (2007). USGS Scientific Investigations Report 2007-5164 (McKenzie River basin turbidity and suspended sediment). U.S. Geological Survey.
- Barnes, R., Lehman, C., Mulla, D. (2014). Priority-flood: an optimal depression-filling and watershed-labeling algorithm for digital elevation models. Computers & Geosciences 62, 117–127.
- Benavides-Solorio, J.D., MacDonald, L.H. (2005). Measurement and prediction of post-fire erosion at the hillslope scale, Colorado Front Range. International Journal of Wildland Fire 14, 457–474.
- Borselli, L., Cassi, P., Torri, D. (2008). Prolegomena to sediment and flow connectivity in the landscape: a GIS and field numerical assessment. Catena 75, 268–277.
- Bragg, H.M., Sobieszczyk, S., Uhrich, M.A., Piatt, D.R. (2007). Suspended-sediment loads and yields in the North Santiam River basin, Oregon, water years 1999–2004. USGS Scientific Investigations Report 2007-5187.
- Desmet, P.J.J., Govers, G. (1996). A GIS procedure for automatically calculating the USLE LS factor on topographically complex landscape units. Journal of Soil and Water Conservation 51, 427–433.
- Eidenshink, J., Schwind, B., Brewer, K., Zhu, Z.-L., Quayle, B., Howard, S. (2007). A project for monitoring trends in burn severity. Fire Ecology 3(1), 3–21.
- Eugene Water & Electric Board (2021–2025). Drinking Water Source Protection: State of the Watershed reports (McKenzie River).
- Hamel, P., Chaplin-Kramer, R., Sim, S., Mueller, C. (2015). A new approach to modeling the sediment retention service (InVEST 3.0): case study of the Cape Fear catchment, North Carolina, USA. Science of the Total Environment 524–525, 166–177.
- Health Canada (2012). Guidelines for Canadian Drinking Water Quality: Guideline Technical Document — Turbidity.
- Hohner, A.K., Cawley, K., Oropeza, J., Summers, R.S., Rosario-Ortiz, F.L. (2016). Drinking water treatment response following a Colorado wildfire. Water Research 105, 187–198.
- Key, C.H., Benson, N.C. (2006). Landscape assessment (LA): sampling and analysis methods. In: FIREMON. USDA Forest Service Gen. Tech. Rep. RMRS-GTR-164-CD.
- Larsen, I.J., MacDonald, L.H. (2007). Predicting postfire sediment yields at the hillslope scale: testing RUSLE and Disturbed WEPP. Water Resources Research 43, W11412. doi:10.1029/2006WR005560.
- McCool, D.K., Brown, L.C., Foster, G.R., Mutchler, C.K., Meyer, L.D. (1987). Revised slope steepness factor for the Universal Soil Loss Equation. Transactions of the ASAE 30, 1387–1396.
- McKay, L., et al. (2012). NHDPlus Version 2: User Guide. U.S. EPA and USGS.
- Moody, J.A., Martin, D.A. (2009). Synthesis of sediment yields after wildland fire in different rainfall regimes in the western United States. International Journal of Wildland Fire 18, 96–115.
- New Mexico Environment Department (2025). Reducing Disaster Impact on Water Systems. Presentation to the Water and Natural Resources Committee, New Mexico Legislature, July 1, 2025.
- Newcombe, C.P., Jensen, J.O.T. (1996). Channel suspended sediment and fisheries: a synthesis for quantitative assessment of risk and impact. North American Journal of Fisheries Management 16, 693–727.
- Parsons, A., Robichaud, P.R., Lewis, S.A., Napper, C., Clark, J.T. (2010). Field guide for mapping post-fire soil burn severity. USDA Forest Service Gen. Tech. Rep. RMRS-GTR-243.
- Renard, K.G., Foster, G.R., Weesies, G.A., McCool, D.K., Yoder, D.C. (1997). Predicting Soil Erosion by Water: A Guide to Conservation Planning with the Revised Universal Soil Loss Equation (RUSLE). USDA Agriculture Handbook 703.
- Malmon, D.V., Reneau, S.L., Katzman, D., Lavine, A., Lyman, J. (2007). Suspended sediment transport in an ephemeral stream following wildfire. Journal of Geophysical Research: Earth Surface 112, F02006.
- Peterman-Phipps, C., Murphy, S.F., Clark, G.D., McCleskey, B.R., Meador, M.R., Akie, G.A., Alpers, C.N., Anderson, C., Blake, J.M., Carpenter, K.D., Clow, D.W., Mendez, G., Payne, S.E., Sleeter, R.R., Qi, S.L., Ebel, B.A. (2026a). Water quality data for selected post-wildfire watersheds in the western United States, water years 2021–2024. U.S. Geological Survey data release, doi:10.5066/P13QOUKH.
- Peterman-Phipps, C.L., Murphy, S.F., Clark, G.D., Akie, G.A., Alpers, C.N., Blake, J.M., Elliott, S.M., Johnson, Z.C., and others (2026b). Strategic monitoring of post-wildfire water-quality: a prototype regional observation network. Frontiers in Water 8, 1944288, doi:10.3389/frwa.2026.1944288.
- Robichaud, P.R., Pierson, F.B., Brown, R.E., Wagenbrenner, J.W. (2008). Measuring effectiveness of three postfire hillslope erosion barrier treatments, western Montana, USA. Hydrological Processes 22, 159–170.
- Robichaud, P.R., Lewis, S.A., Wagenbrenner, J.W., Ashmun, L.E., Brown, R.E. (2013). Post-fire mulching for runoff and erosion mitigation Part I: Effectiveness at reducing hillslope erosion rates. Catena 105, 75–92.
- Staley, D.M., Negri, J.A., Kean, J.W., Laber, J.L., Tillery, A.C., Youberg, A.M. (2016). Updated logistic regression equations for the calculation of post-fire debris-flow likelihood in the western United States. USGS Open-File Report 2016-1106.
- Staley, D.M., Negri, J.A., Kean, J.W., Laber, J.L., Tillery, A.C., Youberg, A.M. (2017). Prediction of spatially explicit rainfall intensity–duration thresholds for post-fire debris-flow generation in the western United States. Geomorphology 278, 149–162.
- U.S. Geological Survey (2025). 2020 Post-Wildfire Debris-Flow Hazard Assessments; 2022 Post-Wildfire Debris-Flow Hazard Assessments. ScienceBase items 68bb430fd4be025329aa1c10 and 68bb4323d4be025329aa1c18 (public domain).
- U.S. EPA. National Primary Drinking Water Regulations, 40 CFR 141.173 and 141.551 (filtered-water turbidity standards).
- Vigiak, O., Borselli, L., Newham, L.T.H., McInnes, J., Roberts, A.M. (2012). Comparison of conceptual landscape metrics to define hillslope-scale sediment delivery ratio. Geomorphology 138, 74–88.
- Wagenbrenner, J.W., MacDonald, L.H., Rough, D. (2006). Effectiveness of three post-fire rehabilitation treatments in the Colorado Front Range. Hydrological Processes 20, 2989–3006.
- Wischmeier, W.H., Smith, D.D. (1978). Predicting Rainfall Erosion Losses: A Guide to Conservation Planning. USDA Agriculture Handbook 537.
- Wieczorek, M.E., Jackson, S.E., Schwarz, G.E. (2018). Select attributes for NHDPlus version 2.1 reach catchments and modified network routed upstream watersheds for the conterminous United States. U.S. Geological Survey data release, doi:10.5066/F7765D7V.
- Writer, J.H., Hohner, A., Oropeza, J., Schmidt, A., Cawley, K.M., Rosario-Ortiz, F.L. (2014). Water treatment implications after the High Park Wildfire, Colorado. Journal AWWA 106(4), E189–E199.
