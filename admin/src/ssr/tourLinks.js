/** Booking links shared by tour and operator pages: every outbound affiliate
 * link goes through /api/track-click so clicks are counted per tour. */
function trackingUrl(tourSlug, platform, realUrl, src) {
  return `/api/track-click?tour=${encodeURIComponent(tourSlug)}&platform=${platform}${src ? `&src=${encodeURIComponent(src)}` : ""}&url=${encodeURIComponent(realUrl)}`;
}

/** Every booking option that is switched on for this tour, FareHarbor first. */
function bookingOptions(tour) {
  const bl = tour.bookingLinks || {};
  const list = [];
  if ((!bl.fareharbor || bl.fareharbor.show !== false) && tour.fareharborRegularLink) {
    list.push({ key: "fareharbor", label: "FareHarbor", note: "Operator's own booking system — no third-party markup", url: tour.fareharborRegularLink });
  }
  [["viator", "Viator"], ["getyourguide", "GetYourGuide"], ["tripadvisor", "TripAdvisor"]].forEach(([key, label]) => {
    if (bl[key] && bl[key].show && bl[key].url) list.push({ key, label, note: "Book on " + label, url: bl[key].url });
  });
  return list;
}

module.exports = { trackingUrl, bookingOptions };
