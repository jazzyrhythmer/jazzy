export function setupMotion(toggle) {
  const media = matchMedia('(prefers-reduced-motion: reduce)');
  const key = 'jazzy-motion';
  const images = new Map();
  let preference = sessionStorage.getItem(key);
  const enabled = () => preference === null ? !media.matches : preference === 'on';

  function syncImage(img, visible) {
    const source = enabled() && visible ? img.dataset.motion : img.dataset.still;
    if (img.getAttribute('src') !== source) img.src = source;
  }

  const observer = typeof IntersectionObserver === 'undefined' ? null :
    new IntersectionObserver(entries => {
      for (const {target, isIntersecting} of entries) {
        if (!images.has(target)) continue;
        images.set(target, isIntersecting);
        syncImage(target, isIntersecting);
      }
    });

  function sync() {
    for (const [img, visible] of images) syncImage(img, visible);
    toggle.textContent = enabled() ? 'Pause animations' : 'Play animations';
    toggle.setAttribute('aria-pressed', String(!enabled()));
  }

  toggle.addEventListener('click', () => {
    preference = enabled() ? 'off' : 'on';
    sessionStorage.setItem(key, preference);
    sync();
  });
  media.addEventListener('change', sync);
  addEventListener('pageshow', () => {
    preference = sessionStorage.getItem(key);
    sync();
  });
  sync();

  return {
    add(img, visibleOnly = false) {
      img.dataset.still = img.getAttribute('src');
      const visible = !visibleOnly || !observer;
      images.set(img, visible);
      if (!visible) observer.observe(img);
      syncImage(img, visible);
    },
    remove(img) {
      images.delete(img);
      observer?.unobserve(img);
    },
  };
}
