// The skeleton of the Git Log: the tab bar, the three panes and the splitters between them.
import { h, splitter } from '../shared/dom';
import { saveUi, ui } from './state';

const root = document.getElementById('root')!;
export const tabsBar = h('div.tabs');
export const branchesPane = h('div.log-branches');
export const splitL = h('div.split-h');
export const mainPane = h('div.log-main');
export const splitR = h('div.split-h');
export const detailsPane = h('div.log-details');
export const toolbar = h('div.toolbar.log-toolbar');
export const head = h('div.log-table-head');

tabsBar.setAttribute('role', 'tablist');
export const emptyMsg = h('div.empty.hidden');
/** Runs along the top of the table while its commits are loaded anew. */
export const loadingBar = h('div.log-progress', { role: 'progressbar', 'aria-label': 'Loading commits' });

mainPane.append(toolbar, head, loadingBar, emptyMsg);
root.append(h('div.log-root', tabsBar, h('div.log-body', branchesPane, splitL, mainPane, splitR, detailsPane)));

if (ui.branchesW) {
  branchesPane.style.flexBasis = ui.branchesW + 'px';
}
if (ui.detailsW) {
  detailsPane.style.flexBasis = ui.detailsW + 'px';
}

splitter(splitL, branchesPane, { min: 120, onDone: s => {
  ui.branchesW = s;
  saveUi();
} });

splitter(splitR, detailsPane, { invert: true, min: 180, onDone: s => {
  ui.detailsW = s;
  saveUi();
} });
