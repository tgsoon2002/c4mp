// legend.js: the map legend (swatches, overlay toggles). panel.js calls P.legend.setup() at load and on mode change.
// LAY-12c (b389): split out of panel.js; registers P.legend on window.C4PM_PANEL_PARTS (viewModel.js creates it).
(function(){
  'use strict';

  const P = window.C4PM_PANEL_PARTS;
  if (!P) return;
  const map = window.C4PM_MAP;

  // ===== Legend =====
  function setupLegend() {
    const legend = document.getElementById('legend');
    if (!legend) return;

    legend.innerHTML = '';

    // b600: #legend is a <details> card at the bottom right of the map (style.css #legend): the summary is its handle,
    // closed by default so it never covers the map; the open state survives a rebuild (the element stays).
    const summary = document.createElement('summary');
    summary.className = 'ui-label';
    summary.textContent = 'Legend';
    legend.appendChild(summary);

    const body = document.createElement('div');
    body.className = 'legend-body';
    legend.appendChild(body);

    // Swatches
    const swatchesDiv = document.createElement('div');
    swatchesDiv.className = 'ui-stack';

    // b142: the swatches come from the kind table (C4PM_MODE.legend): the arch kinds, plus the kinds of the current view (screen in io)
    const kinds = (window.C4PM_MODE ? window.C4PM_MODE.legend() : []).map(r => ({ label: r.label, varName: '--' + r.color }));

    kinds.forEach(kind => {
      const swatchRow = document.createElement('div');
      swatchRow.className = 'legend-color';

      const swatch = document.createElement('div');
      swatch.className = 'legend-swatch';
      swatch.style.setProperty('--swatch', 'var(' + kind.varName + ')');   // the kind's colour token, read by .legend-swatch
      swatchRow.appendChild(swatch);

      const label = document.createElement('span');
      label.textContent = kind.label;
      swatchRow.appendChild(label);

      swatchesDiv.appendChild(swatchRow);
    });
    body.appendChild(swatchesDiv);

    // Overlay toggles
    const togglesDiv = document.createElement('div');
    togglesDiv.className = 'ui-stack legend-sep';

    if (map && map.setOverlay && map.overlays) {
      // b1265: no code read (C4PM_DATA.noCode): nothing was compared or checked, so these three have nothing to show
      const overlayNames = window.C4PM_DATA && window.C4PM_DATA.noCode ? [] : ['drift', 'findings', 'stubs'];
      if (window.C4PM_DATA && window.C4PM_DATA.board) overlayNames.push('board');   // P16-B29: only a page with a board lists it
      if (window.C4PM_DATA && window.C4PM_DATA.tests) overlayNames.push('tests');   // Phase 26 (T26-10): only a page with tests lists it
      overlayNames.forEach(name => {
        const label = document.createElement('label');
        label.className = 'legend-overlay';

        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = map.overlays[name] || false;
        checkbox.addEventListener('change', () => {
          map.setOverlay(name, checkbox.checked);
        });
        label.appendChild(checkbox);

        const labelText = document.createElement('span');
        labelText.textContent = name.charAt(0).toUpperCase() + name.slice(1);
        label.appendChild(labelText);

        togglesDiv.appendChild(label);
      });
    }
    if (togglesDiv.children.length || !(window.C4PM_DATA && window.C4PM_DATA.noCode)) body.appendChild(togglesDiv);
    // (b600: the old hint line here repeated #hud-bl, the map's how-to corner; dropped)
  }

  P.legend = { setup: setupLegend };
})();
