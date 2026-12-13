import './styles.css';
import { chrome, PREPRINT_URL } from './common.js';
import { research, facts } from './research.js';

chrome('about.html');
if (PREPRINT_URL) document.getElementById('preprint-line').innerHTML = `<a href="${PREPRINT_URL}" rel="noopener">Read the preprint</a>. Additions coming soon.`;
const set = (id, text) => (document.getElementById(id).textContent = text);
research().then((r) => {
  const F = facts(r);
  set('r-gauges', `I looked at ${F.gauges}. For each gauge I compared turbidity before and after fires upstream, after accounting for river flow and weather.`);
  set('r-levels', F.levels);
  set('r-spikes', F.spikes);
  set('r-concentrated', F.concentrated);
  set('r-power', F.power);
  set('r-classifier', F.classifier);
  set('r-lesson', F.lesson);
  set('r-status', `Status: ${F.status}`);
}).catch((e) => set('r-levels', `Research numbers could not be loaded (${e.message}).`));
