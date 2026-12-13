import './styles.css';
import { chrome } from './common.js';
import { research, facts } from './research.js';

chrome('learn.html');
research().then((r) => {
  const F = facts(r);
  document.getElementById('lesson-text').textContent = `This mattered in the author's own study. ${F.lesson} The corrected analysis sets the cutoff on held-out days instead.`;
}).catch(() => {});
