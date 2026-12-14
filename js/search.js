/**
 * search.js — reusable "search as you type" city box.
 *
 * createCitySearch() turns an <input> + <ul> pair into an accessible
 * autocomplete. It is used twice: the main search in the top bar and the
 * "Add a city" box on the comparison page.
 *
 * Flow: user types → wait 300 ms (debounce) → cancel any older request →
 * call the Geocoding API → show suggestions → user picks one → onSelect(city).
 */
import { searchCities, isAbortError } from './api.js';
import { debounce, escapeHTML, formatCoordinates } from './utils.js';

const MIN_QUERY_LENGTH = 2;

/**
 * @param {Object} options
 * @param {HTMLInputElement} options.input
 * @param {HTMLUListElement} options.list
 * @param {(city: Object) => void} options.onSelect
 */
export function createCitySearch({ input, list, onSelect }) {
  let results = [];          // cities currently shown in the list
  let activeIndex = -1;      // which suggestion is highlighted by the keyboard
  let controller = null;     // AbortController of the request in flight

  /* ---------- Showing and hiding the list ---------- */

  function open() {
    list.hidden = false;
    input.setAttribute('aria-expanded', 'true');
  }

  function close() {
    list.hidden = true;
    input.setAttribute('aria-expanded', 'false');
    input.removeAttribute('aria-activedescendant');
    activeIndex = -1;
  }

  function showMessage(message, isError = false) {
    results = [];
    list.innerHTML = `<li class="search-message${isError ? ' is-error' : ''}" role="presentation">${escapeHTML(message)}</li>`;
    open();
  }

  function renderResults() {
    if (results.length === 0) {
      showMessage(`No cities match "${input.value.trim()}". Check the spelling and try again.`);
      return;
    }

    // City names come from the API, so they are escaped before entering the HTML
    list.innerHTML = results.map((city, index) => `
      <li class="search-option" role="option" id="${list.id}-option-${index}" data-index="${index}" aria-selected="false">
        <div>
          <div class="search-option-name">${escapeHTML(city.name)}${city.countryCode ? `<span class="country-code">${escapeHTML(city.countryCode)}</span>` : ''}</div>
          <div class="search-option-meta">${escapeHTML([city.admin1, city.country].filter(Boolean).join(', '))}</div>
        </div>
        <span class="search-option-coords">${formatCoordinates(city.latitude, city.longitude)}</span>
      </li>`).join('');
    activeIndex = -1;
    open();
  }

  function highlight(index) {
    const options = list.querySelectorAll('.search-option');
    if (options.length === 0) return;
    activeIndex = (index + options.length) % options.length;   // wrap around
    options.forEach((option, i) => option.setAttribute('aria-selected', String(i === activeIndex)));
    const activeOption = options[activeIndex];
    input.setAttribute('aria-activedescendant', activeOption.id);
    activeOption.scrollIntoView({ block: 'nearest' });
  }

  function choose(index) {
    const city = results[index];
    if (!city) return;
    controller?.abort();
    input.value = '';
    close();
    input.blur();
    onSelect(city);
  }

  /* ---------- Talking to the API ---------- */

  async function runSearch(query) {
    // Cancel the previous request so an old, slow answer can't overwrite a newer one
    controller?.abort();
    controller = new AbortController();

    showMessage('Searching…');
    try {
      results = await searchCities(query, { signal: controller.signal });
      // Ignore the answer if the user has cleared or changed the box meanwhile
      if (input.value.trim() !== query) return;
      renderResults();
    } catch (error) {
      if (isAbortError(error)) return;
      showMessage(`Search failed: ${error.message}`, true);
    }
  }

  const debouncedSearch = debounce((query) => runSearch(query), 300);

  /* ---------- Event listeners ---------- */

  input.addEventListener('input', () => {
    const query = input.value.trim();
    if (query.length === 0) {
      controller?.abort();
      close();
      return;
    }
    // Input validation: a city name must contain at least one letter
    if (!/\p{L}/u.test(query)) {
      showMessage('Please type a city name using letters.', true);
      return;
    }
    if (query.length < MIN_QUERY_LENGTH) {
      showMessage(`Type at least ${MIN_QUERY_LENGTH} characters…`);
      return;
    }
    debouncedSearch(query);
  });

  input.addEventListener('keydown', (event) => {
    switch (event.key) {
      case 'ArrowDown':
        event.preventDefault();
        if (list.hidden && results.length) open();
        highlight(activeIndex + 1);
        break;
      case 'ArrowUp':
        event.preventDefault();
        highlight(activeIndex - 1);
        break;
      case 'Enter':
        event.preventDefault();
        if (results.length) choose(activeIndex >= 0 ? activeIndex : 0);
        break;
      case 'Escape':
        close();
        break;
      default:
        break;
    }
  });

  // mousedown (not click) fires before the input loses focus
  list.addEventListener('mousedown', (event) => {
    const option = event.target.closest('.search-option');
    if (!option) return;
    event.preventDefault();
    choose(Number(option.dataset.index));
  });

  input.addEventListener('focus', () => {
    if (results.length && input.value.trim()) open();
  });

  // Close when clicking anywhere else on the page
  document.addEventListener('click', (event) => {
    if (!input.parentElement.contains(event.target)) close();
  });

  return { close };
}
