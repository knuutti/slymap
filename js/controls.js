/* Map UI controls. They stay on the map across map switches and are
 * updated with set*() calls instead of being recreated. */

export const MousePosition = L.Control.extend({
  options: { position: 'bottomleft' },

  onAdd() {
    this._div = L.DomUtil.create('div', 'mouseposition');
    this.setPosition([0, 0]);
    return this._div;
  },

  /* null hides the readout (maps without a calib) */
  setPosition(position) {
    this._div.hidden = !position;
    if (position) {
      this._div.innerHTML = `X: ${position[0]} ; Y: ${position[1]}`;
    }
  },
});
