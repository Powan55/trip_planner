'use client';

import { useEffect, useId, useRef, useState } from 'react';
import BookingForm from '@/components/booking-form';
import { useItineraryContext } from '@/components/itinerary-provider';
import { TRIP_DATES, formatDate } from '@/lib/trip-data';
import { bookingLines, checkOutDay } from '@/lib/booking';
import { describeItemTime } from '@/lib/item-time-display';
import { selectTripBookings, type TripBooking } from '@/lib/trip-bookings';
import { withBasePath } from '@/lib/base-path';
import { TRIP_DATES_PENDING } from '@/core/dates';

const rowKey = ({ date, item }: TripBooking) => `${date}:${item.id}`;

/** /flights body on a custom trip: its travel and hotel itinerary items, and the form to add or edit them. */
export default function TripBookings() {
  const { getDayPlan, hydrated } = useItineraryContext();
  const bookings = hydrated ? selectTripBookings((d) => getDayPlan(d).items, TRIP_DATES) : [];
  const [form, setForm] = useState<{ stay: boolean; editing?: TripBooking } | null>(null);
  const id = useId();
  const returnTo = useRef<string | null>(null);

  // The buttons are gone while the form is open, so focus goes back once they are on the page again.
  useEffect(() => {
    if (form || !returnTo.current) return;
    (document.getElementById(`${id}${returnTo.current}`) ?? document.getElementById(`${id}travel`))?.focus();
    returnTo.current = null;
  }, [form, id]);

  return (
    <section
      aria-labelledby="trip-bookings-title"
      data-testid="trip-bookings"
      className="mx-auto max-w-2xl px-4 pb-16 pt-[calc(var(--nav-h)+2rem)] sm:px-6"
    >
      <h1 id="trip-bookings-title" className="pr">Flights and stays</h1>
      {form ? (
        <BookingForm
          {...form}
          onClose={(saved) => {
            returnTo.current = saved ? rowKey(saved) : form.stay ? 'stay' : 'travel';
            setForm(null);
          }}
        />
      ) : (
        <>
          {bookings.length === 0 ? (
            <p className="empty mt-3">Nothing booked yet.</p>
          ) : (
            <ul className="mt-3 divide-y divide-[color:var(--border-ui)]">
              {bookings.map((row) => {
                const { date, item } = row;
                const stay = item.booking ? item.booking.kind === 'stay' : item.category === 'hotel';
                const when = [formatDate(date), describeItemTime(item, date)?.label];
                return (
                  <li key={rowKey(row)} className="flex items-start justify-between gap-3 py-3">
                    <div className="min-w-0 [overflow-wrap:anywhere]">
                      <p className="pr pr--lo">
                        {[...when, !item.booking && (stay ? 'Stay' : 'Travel')].filter(Boolean).join(' · ')}
                      </p>
                      <p className="mt-1 text-t-body font-semibold leading-snug text-ink-hi">{item.title}</p>
                      {item.booking && (
                        <div className="mt-1 text-t-sm text-ink-mid">
                          {bookingLines(item.booking).map((line) => <p key={line}>{line}</p>)}
                          {stay && !TRIP_DATES_PENDING && <p>Check-out {formatDate(checkOutDay(date, item.endDate))}</p>}
                        </div>
                      )}
                      {item.location && <p className="pr pr--lo mt-1">{item.location}</p>}
                    </div>
                    <button
                      type="button"
                      id={`${id}${rowKey(row)}`}
                      aria-label={`Edit ${item.title}`}
                      onClick={() => setForm({ stay, editing: row })}
                      className="btn btn--2 shrink-0 px-4"
                    >
                      Edit
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
          <div className="mt-6 flex flex-wrap gap-2">
            <button type="button" id={`${id}travel`} onClick={() => setForm({ stay: false })} className="btn px-4">
              Add travel
            </button>
            <button type="button" id={`${id}stay`} onClick={() => setForm({ stay: true })} className="btn btn--2 px-4">
              Add stay
            </button>
          </div>
        </>
      )}
      <a
        href={withBasePath('/plan/')}
        className="pr mt-6 inline-flex min-h-tap items-center rounded-r1 border border-[color:hsl(var(--accent))] px-4 text-[color:hsl(var(--accent))] outline-none transition-colors hover:bg-white/5 focus-visible:ring-2 focus-visible:ring-ring"
      >
        Add in the planner
      </a>
    </section>
  );
}
