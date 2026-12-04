const RequestCareModal = window.RequestCareModal = ({ onClose }) => {
  const [step, setStep] = useState(1);
  const [serviceType, setServiceType] = useState('');
  const [otherCareText, setOtherCareText] = useState('');
  const [date, setDate] = useState(() => {
    if (window.__requestCareDate) {
      const d = window.__requestCareDate;
      delete window.__requestCareDate;
      return d;
    }
    return '';
  });
  // v1.171.0 — opened from a coverage-gap card: the gap's start, end and loved one, filled in.
  const [span] = useState(() => {
    const sp = window.__requestCareSpan;
    if (sp) delete window.__requestCareSpan;
    return sp || null;
  });
  const [time, setTime] = useState(() => (span && span.start) || '08:00');
  const [expandedHour, setExpandedHour] = useState(null); // which hour pill is expanded to show :15/:30/:45
  const timeScrollRef = useRef(null);
  const [duration, setDuration] = useState('');
  // v1.150.0 — the END is what you set (or a length pill sets it for you); `duration` is worked
  // out from start and end. Moving the start keeps the end — Pete: "start time and end time are
  // the most important."
  const [endTime, setEndTime] = useState(() => (span && span.end) || '');
  useEffect(() => {
    if (!endTime) return;
    const h = TimeRange.hoursBetween(time, endTime);
    setDuration(h != null ? String(h) : '');
  }, [time]);
  const [instructions, setInstructions] = useState('');
  const [recurrence, setRecurrence] = useState('none');
  const [recurrenceWeeks, setRecurrenceWeeks] = useState('4');
  // v1.106.33 — Pete: "Would it be easier for me to make an appointment for MTWThF from 9-5
  // for four weeks instead of doing separate appointments for every day?" Mon–Fri for a
  // month used to be five bookings, five recurrence groups and five cards for the caregiver
  // to accept. One of each now.
  const [recurrenceDays, setRecurrenceDays] = useState(['mon', 'tue', 'wed', 'thu', 'fri']);
  const [selectedCaregiver, setSelectedCaregiver] = useState(() => {
    if (window.__requestCareCaregiver) {
      const cg = window.__requestCareCaregiver;
      delete window.__requestCareCaregiver;
      return cg;
    }
    return null;
  });
  const [matchedCaregivers, setMatchedCaregivers] = useState([]);
  const [loadingCaregivers, setLoadingCaregivers] = useState(false);
  const [assignedCaregivers, setAssignedCaregivers] = useState(null);
  const [costPreview, setCostPreview] = useState(null);
  const [proposedRate, setProposedRate] = useState('');
  const [localAvgRate, setLocalAvgRate] = useState(null);
  const [careRecipients, setCareRecipients] = useState([]);
  const [selectedRecipientId, setSelectedRecipientId] = useState(() => (span && span.recipientId) || '');
  const [submitError, setSubmitError] = useState('');
  const [confirmationData, setConfirmationData] = useState(null); // { title, details[] }
  const [existingSessions, setExistingSessions] = useState([]);
  const [interviewRequired, setInterviewRequired] = useState(false);
  const [interviewType, setInterviewType] = useState('video');
  const [visitCounts, setVisitCounts] = useState({}); // caregiverId → { count, caregiverName }
  const [careHistory, setCareHistory] = useState(null); // { visits, totalCount } for selected caregiver
  const [showCareHistory, setShowCareHistory] = useState(false);
  const [privateOnly, setPrivateOnly] = useState(false); // don't open to others if caregiver declines
  const [flexTiming, setFlexTiming] = useState('flexible'); // 'strict' | 'flexible' | 'open'
  // v1.151.0 — step 2, thinned. Open request is the default; "pick" opens the ranked list.
  const [whoMode, setWhoMode] = useState(() => (selectedCaregiver ? 'pick' : 'open'));
  // A caregiver handed in from outside (an edit, "Book again") arrives as {caregiverId, name};
  // once the ranked list loads, swap in the full entry so visits, stars and the intro-call
  // rule read the real record.
  useEffect(() => {
    if (!selectedCaregiver || !matchedCaregivers.length) return;
    const full = matchedCaregivers.find(cg => cg.caregiverId === selectedCaregiver.caregiverId);
    if (full && full !== selectedCaregiver && selectedCaregiver.visitCount === undefined) setSelectedCaregiver(full);
  }, [matchedCaregivers]);
  const [showLapsed, setShowLapsed] = useState(false);
  const [showMoreOptions, setShowMoreOptions] = useState(false);
  const [showCostDetail, setShowCostDetail] = useState(false);
  const [editingRate, setEditingRate] = useState(false);
  const [rateDraft, setRateDraft] = useState('');
  const [visitEvents, setVisitEvents] = useState([]);
  const [rideEventIds, setRideEventIds] = useState([]);

  // ─── v1.129.2 — Edit request (Pete, 11/17) ───
  // "I want to be able to edit the details of the appointment after I've sent it… change it from
  // companionship to personal care. Or adjust the time request. Or make it repeating. Or offer it
  // only to Tina. Or anyone. Or request an interview." The form opens filled in from
  // GET /api/sessions/:id/edit-draft and submits a new request that REPLACES the original
  // (POST /api/sessions with `replaces`); the server retires the original only after the new one
  // exists, and only the visits nobody has taken.
  const [editing] = useState(() => {
    const e = window.__requestCareEdit;
    if (e) delete window.__requestCareEdit;
    return e || null; // { sessionId }
  });
  const [editDraft, setEditDraft] = useState(null);
  const [editScope, setEditScope] = useState('this'); // 'this' | 'series'
  const applyRecurrenceFromDraft = (draft, scope) => {
    if (draft && draft.recurrence && scope === 'series') {
      setRecurrence(draft.recurrence.rule || 'weekly');
      if (draft.recurrence.days && draft.recurrence.days.length) setRecurrenceDays(draft.recurrence.days);
      setRecurrenceWeeks(String(Math.min(12, Math.max(draft.recurrence.rule === 'days' ? 1 : 2, draft.recurrence.weeks || 2))));
    } else {
      setRecurrence('none');
    }
  };
  useEffect(() => {
    if (!editing) return;
    let cancelled = false;
    (async () => {
      try {
        const res = await apiFetch(`/api/sessions/${editing.sessionId}/edit-draft`);
        const d = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (!res.ok) { setSubmitError(d.error || 'Could not load this request to edit.'); return; }
        setEditDraft(d);
        const st = String(d.serviceType || '');
        if (st.startsWith('other:')) { setServiceType('other'); setOtherCareText(st.slice(6)); }
        else setServiceType(st);
        if (d.careRecipientId) setSelectedRecipientId(d.careRecipientId);
        setDate(d.date || '');
        setTime(d.time || '08:00');
        setDuration(d.durationHours != null ? String(d.durationHours) : '');
        setEndTime(d.durationHours != null ? TimeRange.endOf(d.time || '08:00', d.durationHours) : '');
        setInstructions(d.specialInstructions || '');
        const scope = d.recurrence ? 'series' : 'this';
        setEditScope(scope);
        applyRecurrenceFromDraft(d, scope);
        setSelectedCaregiver(d.offeredTo ? { caregiverId: d.offeredTo.caregiverId, name: d.offeredTo.name } : null);
        setWhoMode(d.offeredTo ? 'pick' : 'open');
        setPrivateOnly(!!d.privateOnly);
        setProposedRate(d.proposedRate != null ? String(d.proposedRate) : '');
        setInterviewRequired(!!d.interviewRequired);
        if (d.interviewType) setInterviewType(d.interviewType);
        if (d.flexTiming) setFlexTiming(d.flexTiming);
      } catch (e) {
        if (!cancelled) setSubmitError('Could not load this request to edit.');
      }
    })();
    return () => { cancelled = true; };
  }, []);
  // The request being edited must not warn about overlapping with itself.
  const replacedIds = editDraft ? (editScope === 'series' ? (editDraft.seriesIds || [editDraft.sessionId]) : [editDraft.sessionId]) : [];

  // Short-notice detection
  const shortNotice = (() => {
    if (!date || !time) return false;
    const sessionStart = new Date(date + 'T' + time + ':00');
    const now = new Date();
    const hoursUntil = (sessionStart.getTime() - now.getTime()) / (1000 * 60 * 60);
    return hoursUntil < 24 && hoursUntil > -1;
  })();

  // Recalculate cost breakdown when proposedRate changes
  const getDisplayCost = () => {
    if (!costPreview) return null;
    const rate = proposedRate ? parseFloat(proposedRate) : 0;
    if (!rate || rate <= 0) return costPreview;
    const tierBreakdown = (costPreview.tierBreakdown || []).map(t => ({
      ...t, rate: rate, amount: Math.round(t.hours * rate * 100) / 100,
    }));
    const subtotal = Math.round(tierBreakdown.reduce((s, t) => s + t.amount, 0) * 100) / 100;
    const surcharge = costPreview.shortNotice ? Math.round(subtotal * 0.20 * 100) / 100 : 0;
    const surchargeCaregiver = Math.round(surcharge * 0.8 * 100) / 100;
    const surchargePlatform = Math.round(surcharge * 0.2 * 100) / 100;
    const caregiverPayout = Math.round((subtotal + surchargeCaregiver) * 100) / 100;
    const feePercent = costPreview.platformFeePercent || 20;
    const platformFee = Math.round((subtotal * (feePercent / 100) + surchargePlatform) * 100) / 100;
    const familyTotal = Math.round((caregiverPayout + platformFee) * 100) / 100;
    return { ...costPreview, tierBreakdown, subtotal, surcharge, surchargeBreakdown: { caregiver: surchargeCaregiver, platform: surchargePlatform }, caregiverPayout, platformFee, familyTotal };
  };
  const displayCost = getDisplayCost();

  // Fetch care recipients, assigned caregivers, and existing sessions on mount
  useEffect(() => {
    const fetchData = async () => {
      try {
        const [assignRes, recipRes, sessRes] = await Promise.all([
          apiFetch('/api/assignments'),
          apiFetch('/api/care-recipients'),
          // v1.114.3 — upcoming visits, not the account's oldest 100. The overlap warning below
          // reads this list; capped oldest-first it could not see next month at all, which is
          // how two requests for the same Nov 7 slot went out without a word.
          apiFetch(`/api/sessions?from=${TimezoneHelper.getToday()}&limit=200`),
        ]);
        if (assignRes?.ok) {
          const data = await assignRes.json();
          setAssignedCaregivers(data.assignments || []);
        } else {
          setAssignedCaregivers([]);
        }
        if (recipRes?.ok) {
          const data = await recipRes.json();
          const recipients = data.careRecipients || data.recipients || [];
          setCareRecipients(recipients);
          if (recipients.length === 1) setSelectedRecipientId(recipients[0].id);
        }
        if (sessRes?.ok) {
          const data = await sessRes.json();
          setExistingSessions((data.sessions || []).filter(s => s.status !== 'cancelled'));
        }
      } catch (err) {
        console.error('Failed to fetch data:', err);
        setAssignedCaregivers([]);
      }
    };
    fetchData();
  }, []);

  // Adjust default time if selected hour is unavailable for the chosen date
  useEffect(() => {
    if (!date) return;
    const opts = getTimeOptions();
    // Check if the selected hour exists in available options (ignore minutes — sub-pills are valid)
    if (time) {
      const selectedHour = time.split(':')[0];
      const hourAvailable = opts.find(o => o.val.split(':')[0] === selectedHour);
      if (!hourAvailable) {
        setTime(opts.length > 0 ? opts[0].val : '');
      }
    }
  }, [date]);

  // Auto-scroll to selected time pill — put it at the left edge of the scroll container
  useEffect(() => {
    if (!time || !date) return;
    const doScroll = () => {
      const container = timeScrollRef.current;
      if (!container) return;
      const selected = container.querySelector('[data-time-selected="true"]');
      if (selected) {
        const containerRect = container.getBoundingClientRect();
        const pillRect = selected.getBoundingClientRect();
        // Scroll so the selected pill is at the left edge
        container.scrollLeft += (pillRect.left - containerRect.left);
      }
    };
    // Try multiple times — DOM may not be laid out yet on first render
    setTimeout(doScroll, 50);
    setTimeout(doScroll, 200);
    setTimeout(doScroll, 500);
  }, [time, date]);

  // Fetch visit counts for the selected care recipient (for repeat caregiver nudge)
  useEffect(() => {
    if (!selectedRecipientId) return;
    const fetchCounts = async () => {
      try {
        const res = await apiFetch(`/api/interviews/family-visit-counts/${selectedRecipientId}`);
        if (res?.ok) {
          const data = await res.json();
          setVisitCounts(data.counts || {});
        }
      } catch (err) { console.error('Visit counts fetch error:', err); }
    };
    fetchCounts();
  }, [selectedRecipientId]);

  // Fetch care history when a caregiver with past visits is selected
  useEffect(() => {
    if (!selectedCaregiver || !selectedRecipientId) { setCareHistory(null); return; }
    const cgEntry = visitCounts[selectedCaregiver.caregiverId];
    if (!cgEntry || cgEntry.count === 0) { setCareHistory(null); return; }
    const fetchHistory = async () => {
      try {
        const res = await apiFetch(`/api/interviews/care-history/${selectedCaregiver.userId}/${selectedRecipientId}?limit=5`);
        if (res?.ok) setCareHistory(await res.json());
      } catch (err) { console.error('Care history error:', err); }
    };
    fetchHistory();
  }, [selectedCaregiver, selectedRecipientId, visitCounts]);

  // Build sessions-by-date map for calendar indicators
  const sessionsByDate = {};
  existingSessions.filter(s => !replacedIds.includes(s.id)).forEach(s => {
    const d = s.scheduled_date;
    if (!sessionsByDate[d]) sessionsByDate[d] = [];
    sessionsByDate[d].push(s);
  });

  // Overlap detection — check if selected time+duration conflicts with existing sessions
  const getOverlaps = () => {
    if (!date || !time || !duration) return [];
    const daySess = sessionsByDate[date] || [];
    if (daySess.length === 0) return [];
    const parseTime = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + (m || 0); };
    const newStart = parseTime(time);
    const newEnd = newStart + Number(duration) * 60;
    return daySess.filter(s => {
      if (!s.scheduled_time) return false;
      if (s.status === 'cancelled') return false;
      const sStart = parseTime(s.scheduled_time);
      const sEnd = sStart + (s.duration_hours || 2) * 60;
      return newStart < sEnd && newEnd > sStart;
    });
  };
  const overlappingSessions = getOverlaps();

  // Pre-fill rate from local caregiver average
  useEffect(() => {
    if (!assignedCaregivers || assignedCaregivers.length === 0 || !time) return;
    const hour = parseInt(time.split(':')[0]);
    const rates = assignedCaregivers.map(cg => {
      if (hour >= 6 && hour < 18) return cg.rate_daytime || cg.hourly_rate || 25;
      if (hour >= 18) return cg.rate_nighttime || cg.hourly_rate || 30;
      return cg.rate_overnight || cg.hourly_rate || 35;
    }).filter(r => r > 0);
    if (rates.length > 0) {
      const avg = Math.round(rates.reduce((a, b) => a + b, 0) / rates.length);
      setLocalAvgRate(avg);
      // v1.151.0 — Pete: "I want the offer to start at $23 unless I change it." The family's
      // last offer, remembered on the account, beats the local average.
      const saved = window.__uiPrefs ? Number(window.__uiPrefs['booking.offerRate']) : NaN;
      if (!proposedRate) setProposedRate(String(Number.isFinite(saved) && saved > 0 ? Math.round(saved) : avg));
    }
  }, [assignedCaregivers, time]);

  const hasCaregiverData = assignedCaregivers !== null; // show caregiver section once data loaded (nearby fetch fills in even without assignments)
  // NEW: 2-step flow — Step 1: What & When, Step 2: Caregiver + Confirm
  const reviewStep = 2;

  // Caregiver matching — uses /api/assignments/suggestions which combines
  // session history + formal assignments + nearby available caregivers
  const findMatchingCaregivers = async () => {
    if (!date || !time || !duration || !serviceType) return;
    setLoadingCaregivers(true); // the list stays on screen while it refreshes (v1.151.0)
    const parseTime24 = (t) => { const [h, m] = t.split(':').map(Number); return h * 60 + m; };
    const requestStart = parseTime24(time);
    const requestEnd = requestStart + Number(duration) * 60;

    // Helper: check a caregiver's availability slots for the requested window
    const checkAvailability = async (profileId) => {
      try {
        const slotsRes = await apiFetch(`/api/availability/${profileId}/slots?date=${date}`);
        if (!slotsRes?.ok) return { available: false, reason: 'Could not check availability' };
        const slotsData = await slotsRes.json();
        const daySlots = slotsData.slots?.[date] || [];
        if (daySlots.length === 0) return { available: false, reason: 'Not scheduled this day' };
        for (let m = requestStart; m < requestEnd; m += 60) {
          const slotExists = daySlots.some(s => s.startMinutes <= m && s.startMinutes + 60 > m);
          if (!slotExists) return { available: false, reason: 'Not available at this time' };
        }
        return { available: true };
      } catch (err) {
        return { available: false, reason: 'Could not check availability' };
      }
    };

    try {
      // Fetch smart suggestions (session history + assigned + nearby)
      const qs = new URLSearchParams();
      if (selectedRecipientId) qs.set('careRecipientId', selectedRecipientId);
      // v1.151.0 — the visit itself, so anyone already booked then is marked.
      qs.set('date', date); qs.set('time', time); qs.set('durationHours', String(duration));
      if (editDraft?.sessionId) qs.set('excludeSessionId', editDraft.sessionId);
      const suggestRes = await apiFetch(`/api/assignments/suggestions?${qs.toString()}`);
      let allSuggestions = [];
      if (suggestRes?.ok) {
        const data = await suggestRes.json();
        allSuggestions = data.suggestions || [];
      }

      // Fall back to assignedCaregivers if suggestions endpoint fails
      if (allSuggestions.length === 0 && assignedCaregivers?.length > 0) {
        allSuggestions = assignedCaregivers.map(cg => ({
          caregiver_profile_id: cg.caregiver_profile_id,
          caregiver_user_id: cg.caregiver_user_id,
          first_name: cg.first_name, last_name: cg.last_name,
          hourly_rate: cg.hourly_rate, rate_daytime: cg.rate_daytime,
          rate_nighttime: cg.rate_nighttime, rate_overnight: cg.rate_overnight,
          specialties: cg.specialties || [], certifications: cg.certifications || [],
          open_to_interview: cg.open_to_interview,
          visit_count: 0, source: 'assigned', distance: null,
        }));
      }

      // Check availability for each and build display list
      // v1.151.0 — availability for everyone at once, not one request after another.
      const avails = await Promise.all(allSuggestions.map(cg => checkAvailability(cg.caregiver_profile_id)));
      const matches = [];
      for (const [ci, cg] of allSuggestions.entries()) {
        const cgName = `${cg.first_name} ${cg.last_name}`;
        const hasSkill = caregiverMatchesService(cgName, serviceType);
        const rate = cg.hourly_rate || 30;
        const rateDaytime = cg.rate_daytime || rate;
        const rateNighttime = cg.rate_nighttime || rate;
        const rateOvernight = cg.rate_overnight || rate;
        const hasTieredRates = rateDaytime !== rateNighttime || rateDaytime !== rateOvernight;
        const avail = avails[ci];
        const source = cg.source || 'assigned';
        matches.push({
          name: cgName, caregiverId: cg.caregiver_profile_id, userId: cg.caregiver_user_id,
          skills: cg.specialties || [], rate: hasTieredRates ? `Day $${rateDaytime} · Night $${rateNighttime}` : `$${rate}/hr`,
          skillMatch: hasSkill, available: avail.available, openToInterview: !!cg.open_to_interview,
          reason: avail.reason,
          // Source labeling
          isTeam: source === 'history' || source === 'assigned',
          source: source,
          visitCount: Number(cg.visit_count) || 0,
          distance: cg.distance ? `${cg.distance} mi` : null,
          rating: Number(cg.rating_avg) || 0, reviewCount: Number(cg.rating_count) || 0,
          vetted: !!cg.is_background_checked, // v1.174.2 — the blue check on the photo
          // v1.151.0 — what the ranked list reads
          recentVisits: Number(cg.recent_visits) || 0,
          lastCompleted: cg.last_completed_visit || null,
          booked: cg.booked || null,
          dayRate: rateDaytime,
        });
      }

      // v1.151.0 — the order is BookingRank.rank at render time (bookingRank.js).

      setMatchedCaregivers(matches);
    } catch (err) { console.error('Caregiver matching error:', err); setMatchedCaregivers([]); }
    setLoadingCaregivers(false);
  };

  const handleSubmit = async () => {
    setSubmitError('');
    const isOpenRequest = !hasCaregiverData || !selectedCaregiver;

    // Review gating: block booking if there's an outstanding review for this caregiver
    if (selectedCaregiver?.caregiverId) {
      try {
        const checkRes = await apiFetch(`/api/accountability/can-book/${selectedCaregiver.caregiverId}`);
        if (checkRes?.ok) {
          const checkData = await checkRes.json();
          if (!checkData.canBook) {
            setSubmitError(`You have an outstanding review for ${selectedCaregiver.name}. Please leave a review for your previous session before booking again.`);
            return;
          }
        }
      } catch {} // If check fails, allow booking (graceful degradation)
    }

    const recurrenceLabel = recurrence === 'days'
      ? (recurrenceWeeks === '1' ? ` (${recurrenceDays.length} days, this week only)` : ` (${recurrenceDays.length} days a week, ${recurrenceWeeks} weeks)`)
      : recurrence !== 'none' ? ` (${recurrence}, ${recurrenceWeeks} sessions)` : '';
    const recipientId = selectedRecipientId || (careRecipients.length > 0 ? careRecipients[0].id : '');
    if (!recipientId) { setSubmitError('No care recipient found. Please add a care recipient first.'); return; }
    const body = {
      careRecipientId: recipientId, serviceType: resolvedServiceType, scheduledDate: date, scheduledTime: time,
      durationHours: Number(duration),
      // v1.151.0 — rides tagged on the person's appointments go to the caregiver with the notes.
      specialInstructions: [instructions, ...rideLines].filter(t => t && String(t).trim()).join('\n') || undefined,
      status: isOpenRequest ? 'open' : undefined,
      recurrenceRule: recurrence !== 'none' ? recurrence : undefined,
      recurrenceWeeks: recurrence !== 'none' ? parseInt(recurrenceWeeks) : undefined,
      recurrenceDays: recurrence === 'days' ? recurrenceDays.join(',') : undefined,
      caregiverId: selectedCaregiver?.caregiverId || undefined,
      directOffer: selectedCaregiver ? true : undefined,
      privateOnly: selectedCaregiver && privateOnly ? true : undefined,
      // v1.129.2 — this replaces the request being edited (or its later open visits).
      replaces: editDraft ? { sessionId: editDraft.sessionId, scope: editScope } : undefined,
    };
    if (proposedRate && parseFloat(proposedRate) > 0) body.proposedRate = parseFloat(proposedRate);
    if (flexTiming && flexTiming !== 'flexible') body.flexTiming = flexTiming; // default is flexible, only send if different
    if (interviewRequired && showInterview) { body.interviewRequired = true; body.interviewType = interviewType; }
    try {
      const response = await apiFetch('/api/sessions', { method: 'POST', body: JSON.stringify(body) });
      if (response?.ok) {
        window.dispatchEvent(new CustomEvent('sessions-updated'));
        if (body.proposedRate && window.__setUiPref) window.__setUiPref('booking.offerRate', Math.round(body.proposedRate));
        const details = [];
        if (isOpenRequest) {
          details.push('Open \u2014 waiting for caregiver match');
        } else {
          details.push(selectedCaregiver ? `${selectedCaregiver.name} assigned` : 'Best available caregiver will be assigned');
        }
        details.push(`${date} at ${formatTime12(time)}`);
        details.push(`${duration} hour(s) of ${formatServiceType(resolvedServiceType)}`);
        if (proposedRate) details.push(`Offered rate: $${proposedRate}/hr`);
        if (recurrence === 'days') details.push(recurrenceWeeks === '1' ? `${recurrenceDays.length} days, this week only` : `${recurrenceDays.length} days a week, ${recurrenceWeeks} weeks`);
        else if (recurrence !== 'none') details.push(`${recurrence}, ${recurrenceWeeks} sessions`);
        setConfirmationData({
          title: editDraft ? 'Request updated' : (isOpenRequest ? 'Care request posted!' : 'Care request sent!'),
          details,
        });
      } else if (response?.status === 402) {
        const err = await response.json().catch(() => ({}));
        if (err.code === 'NO_PAYMENT_METHOD') {
          setSubmitError('A payment method is required to book sessions. Please add a card in your Payment Settings first.');
        } else if (err.code === 'UNPAID_SESSIONS') {
          const count = err.unpaidCount || 'some';
          setSubmitError(`You have ${count} unpaid session${count !== 1 ? 's' : ''}. Please complete payment before booking new sessions.`);
        } else {
          setSubmitError(err.error || 'Payment issue — please check your payment settings.');
        }
      } else {
        const err = await response.json().catch(() => ({}));
        setSubmitError(err.error || 'Failed to submit care request. Please try again.');
      }
    } catch (err) { console.error('Submit error:', err); setSubmitError('Network error. Please try again.'); }
  };

  const formatTime12 = (t) => {
    if (!t) return '';
    const [h, m] = t.split(':').map(Number);
    const ampm = h >= 12 ? 'PM' : 'AM';
    const displayH = h > 12 ? h - 12 : h === 0 ? 12 : h;
    return `${displayH}:${m.toString().padStart(2, '0')} ${ampm}`;
  };

  // v1.151.0 — Pete: "I click down in pay, and it loads caregivers again and makes the screen
  // flash around." The caregivers depend on WHEN and WHO it is for, never on the rate, so
  // they load on their own effect; the price is the only thing a rate change refreshes.
  useEffect(() => {
    if (step === 2 && date && time && duration && serviceType && hasCaregiverData) findMatchingCaregivers();
  }, [step, selectedRecipientId, hasCaregiverData]);

  // The person's appointments, to tag the ones inside this visit.
  useEffect(() => {
    const rid = selectedRecipientId || (careRecipients[0] && careRecipients[0].id);
    if (step !== 2 || !rid) return;
    let gone = false;
    (async () => {
      try {
        const res = await apiFetch(`/api/care-events/recipient/${rid}`);
        if (res?.ok) { const d = await res.json(); if (!gone) setVisitEvents(d.events || []); }
      } catch (e) { /* tags are a convenience; the request still works without them */ }
    })();
    return () => { gone = true; };
  }, [step, selectedRecipientId, careRecipients.length]);

  useEffect(() => {
    if (step === 2 && date && time && duration && serviceType) {
      // Fetch cost preview
      const fetchCost = async () => {
        try {
          const cgId = selectedCaregiver?.caregiverId || '';
          const params = new URLSearchParams({ scheduledDate: date, scheduledTime: time, durationHours: duration });
          if (cgId) params.set('caregiverId', cgId);
          if (proposedRate && parseFloat(proposedRate) > 0) params.set('proposedRate', proposedRate);
          // v1.111.0 — the service fee can be special to the family that owns this recipient.
          const crForFee = selectedRecipientId || (careRecipients.length > 0 ? careRecipients[0].id : '');
          if (crForFee) params.set('careRecipientId', crForFee);
          const res = await apiFetch(`/api/sessions/cost-preview?${params}`);
          if (res?.ok) setCostPreview(await res.json());
        } catch (err) { console.error('Cost preview error:', err); }
      };
      const t = setTimeout(fetchCost, 250);
      return () => clearTimeout(t);
    }
  }, [step, selectedCaregiver, proposedRate, selectedRecipientId]);

  // ─── Date helpers ───
  const tz = typeof TimezoneHelper !== 'undefined' ? (TimezoneHelper.DEFAULT_TZ || 'America/New_York') : 'America/New_York';
  const todayStr = typeof TimezoneHelper !== 'undefined' ? TimezoneHelper.getToday(tz) : (() => { const n = new Date(); return n.getFullYear() + '-' + String(n.getMonth()+1).padStart(2,'0') + '-' + String(n.getDate()).padStart(2,'0'); })();

  // Time pill options — any hour, filtered to 1h+ from now for today
  const getTimeOptions = () => {
    const opts = [];
    const nowET = typeof TimezoneHelper !== 'undefined' ? TimezoneHelper.getNow(tz) : new Date();
    const isToday = date === todayStr;
    const nowMins = isToday ? (nowET.getHours() * 60 + nowET.getMinutes()) : 0;
    const minStartMins = nowMins + 60;
    for (let h = 0; h < 24; h++) {
      const slotMins = h * 60;
      if (isToday && slotMins < minStartMins) continue;
      const val = `${String(h).padStart(2,'0')}:00`;
      const ampm = h >= 12 ? 'p' : 'a';
      const dh = h > 12 ? h - 12 : h === 0 ? 12 : h;
      const label = h === 0 ? '12a' : `${dh}${ampm}`;
      opts.push({ val, label });
    }
    return opts;
  };

  // Pill style helper
  const pill = (selected) => ({
    padding: '8px 14px', borderRadius: 20, fontSize: 13, fontWeight: 600, cursor: 'pointer',
    border: selected ? '2px solid #1b6b5a' : '1px solid #e0e0e0',
    background: selected ? 'var(--color-success-bg)' : 'var(--bg-card)',
    color: selected ? 'var(--role-text-on-tint)' : 'var(--text-secondary)',
    whiteSpace: 'nowrap', flexShrink: 0, transition: 'all 0.15s',
  });

  // Service options
  const serviceOptions = [
    { value: 'companionship', label: 'Companionship' },
    { value: 'personal_care', label: 'Personal Care' },
    { value: 'housekeeping', label: 'Housekeeping' },
    { value: 'meal_prep', label: 'Meal Prep' },
    { value: 'transportation', label: 'Transport' },
    { value: 'other', label: 'Other' },
  ];
  // Editing a request whose care type predates today's list (seeded "rides",
  // "meals"…) — show that type as its own selected pill so the form never looks
  // blank and saving never silently changes it.
  if (serviceType && serviceType !== 'other' && !serviceOptions.some(o => o.value === serviceType)) {
    const legacyLabel = serviceType.replace(/_/g, ' ').replace(/^./, c => c.toUpperCase());
    serviceOptions.splice(serviceOptions.length - 1, 0, { value: serviceType, label: legacyLabel });
  }

  // Resolve actual service type for submission (handles "other:text" format)
  const resolvedServiceType = serviceType === 'other' && otherCareText.trim()
    ? `other:${otherCareText.trim()}` : serviceType;

  // ─── v1.151.0 — step 2, thinned (Pete, 11/23) ───
  // "Post as open request should lead this screen, with an obvious offer to a specific
  // caregiver" → the two choices are the first thing on the step; the ranked list opens under
  // the second. The ranking itself is window.BookingRank (public/js/bookingRank.js).
  const recipientFirst = (careRecipients.find(r => r.id === selectedRecipientId) || careRecipients[0] || {}).first_name || '';
  const weekdayName = (() => {
    const p = (date || '').split('-').map(Number);
    if (p.length !== 3 || !p.every(Number.isFinite)) return '';
    return ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][new Date(Date.UTC(p[0], p[1] - 1, p[2], 12)).getUTCDay()];
  })();
  const rankedCaregivers = (typeof BookingRank !== 'undefined') ? BookingRank.rank(matchedCaregivers) : matchedCaregivers;
  const bestCaregiver = (typeof BookingRank !== 'undefined') ? BookingRank.bestMatch(rankedCaregivers) : null;
  const savedOfferRate = (() => {
    const v = window.__uiPrefs ? Number(window.__uiPrefs['booking.offerRate']) : NaN;
    return Number.isFinite(v) && v > 0 ? v : null;
  })();
  // An intro call only makes sense the first time this caregiver and this person meet.
  const showInterview = !!selectedCaregiver && !(selectedCaregiver.visitCount > 0);
  const lastSeenLabel = (d) => {
    if (!d || !todayStr) return '';
    const a = d.split('-').map(Number), b = todayStr.split('-').map(Number);
    const days = Math.round((Date.UTC(b[0], b[1] - 1, b[2]) - Date.UTC(a[0], a[1] - 1, a[2])) / 86400000);
    if (days < 0) return '';
    if (days === 0) return 'today';
    if (days < 7) return 'this week';
    if (days < 14) return 'last week';
    if (days < 31) return `${Math.floor(days / 7)} weeks ago`;
    const mon = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][a[1] - 1];
    return `in ${mon}`;
  };
  const initials = (name) => (name || '').split(' ').filter(Boolean).slice(0, 2).map(s => s[0].toUpperCase()).join('');
  // Betty's appointments that fall inside this visit (or on the day with no time set).
  const visitStartMin = (() => { const [h, m] = (time || '').split(':').map(Number); return Number.isFinite(h) ? h * 60 + (m || 0) : null; })();
  const visitEndMin = visitStartMin != null && Number(duration) > 0 ? visitStartMin + Math.round(Number(duration) * 60) : null;
  const eventsDuringVisit = (visitEvents || []).filter(ev => {
    if (ev.event_date !== date) return false;
    if (!ev.event_time) return true;
    const [h, m] = ev.event_time.split(':').map(Number);
    const t = h * 60 + (m || 0);
    return visitStartMin != null && visitEndMin != null && t >= visitStartMin && t < visitEndMin;
  });
  const rideLines = eventsDuringVisit.filter(ev => rideEventIds.includes(ev.id)).map(ev =>
    `Ride needed: ${ev.title}${ev.event_time ? ' at ' + formatTime12(ev.event_time) : ''}${ev.location ? ' (' + ev.location + ')' : ''}`);

  // Loading state
  if (assignedCaregivers === null) {
    return (
      <div className="modal-overlay" onClick={onClose}>
        <div className="modal-content" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 520, textAlign: 'center', padding: 40 }}>
          <div style={{ color: 'var(--text-muted)' }}>Loading...</div>
        </div>
      </div>
    );
  }

  const step1Complete = serviceType && (serviceType !== 'other' || otherCareText.trim()) && date && time && duration && (careRecipients.length <= 1 || selectedRecipientId);

  // ── Confirmation overlay with paper airplane animation ──
  if (confirmationData) {
    return (
      <div className="modal-overlay" onClick={onClose}>
        <div className="modal-content" onClick={(e) => e.stopPropagation()} style={{
          maxWidth: 420, textAlign: 'center', padding: '48px 32px 36px', position: 'relative', overflow: 'hidden',
        }}>
          {/* Animated paper airplane */}
          <div style={{ position: 'relative', height: 100, marginBottom: 16 }}>
            <svg viewBox="0 0 64 64" style={{
              width: 56, height: 56, position: 'absolute', left: '50%', top: '50%',
              transform: 'translate(-50%, -50%)',
              animation: 'planeFloat 2s ease-in-out infinite, planeFadeIn 0.6s ease-out',
            }}>
              <path d="M8 32 L56 8 L36 56 L28 36 Z" fill="var(--role-color)" opacity="0.9" />
              <path d="M28 36 L56 8" stroke="#145c4e" strokeWidth="1.5" fill="none" />
              <path d="M28 36 L36 56 L56 8" fill="#2a8f7a" opacity="0.7" />
            </svg>
            {/* Trail sparkles */}
            {[0,1,2].map(i => (
              <div key={i} style={{
                position: 'absolute', width: 6, height: 6, borderRadius: '50%',
                background: i === 0 ? 'var(--role-color)' : i === 1 ? '#2a8f7a' : '#a8dcd1',
                left: `${28 + i * 10}%`, top: `${55 + i * 5}%`,
                opacity: 0, animation: `sparkle 1.5s ease-out ${0.3 + i * 0.2}s infinite`,
              }} />
            ))}
          </div>
          <h2 style={{ fontSize: 22, fontWeight: 700, color: 'var(--role-text)', margin: '0 0 8px' }}>{confirmationData.title}</h2>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 6, margin: '16px 0 24px' }}>
            {confirmationData.details.map((d, i) => (
              <div key={i} style={{
                fontSize: 14, color: i === 0 ? '#1a1a1a' : 'var(--text-secondary)', fontWeight: i === 0 ? 600 : 400,
                animation: `slideUp 0.4s ease-out ${0.2 + i * 0.08}s both`,
              }}>{d}</div>
            ))}
          </div>
          <button onClick={onClose} style={{
            padding: '12px 36px', background: 'var(--role-color)', color: 'var(--text-on-primary)', border: 'none',
            borderRadius: 10, fontSize: 15, fontWeight: 600, cursor: 'pointer',
            animation: 'slideUp 0.4s ease-out 0.5s both',
          }}>Done</button>
          <style>{`
            @keyframes planeFloat {
              0%, 100% { transform: translate(-50%, -50%) rotate(-8deg); }
              50% { transform: translate(-50%, -60%) rotate(-4deg); }
            }
            @keyframes planeFadeIn {
              0% { opacity: 0; transform: translate(-20%, 20%) rotate(-20deg) scale(0.5); }
              100% { opacity: 1; transform: translate(-50%, -50%) rotate(-8deg) scale(1); }
            }
            @keyframes sparkle {
              0% { opacity: 0; transform: scale(0); }
              30% { opacity: 0.8; transform: scale(1.2); }
              100% { opacity: 0; transform: scale(0) translateX(-20px); }
            }
            @keyframes slideUp {
              0% { opacity: 0; transform: translateY(12px); }
              100% { opacity: 1; transform: translateY(0); }
            }
          `}</style>
        </div>
      </div>
    );
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-content" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 540, maxHeight: '92vh', overflow: 'auto' }}>
        <button className="modal-close" onClick={onClose}>{'\u2715'}</button>
        <div className="modal-header">{editing ? 'Edit request' : (date ? 'Book Care' : 'Request Care')}</div>
        {/* v1.129.2 — a series asks which visits the edit is for, like Cancel does. */}
        {editDraft && editDraft.recurrence && editDraft.recurrence.count > 1 && (
          <div role="radiogroup" aria-label="Which visits to edit" style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginBottom: 12 }}>
            {[['this', 'Just this visit'], ['series', `This and the later open visits (${editDraft.recurrence.count})`]].map(([v, l]) => (
              <button key={v} type="button" role="radio" aria-checked={editScope === v}
                onClick={() => { setEditScope(v); applyRecurrenceFromDraft(editDraft, v); }}
                style={{ flex: '1 1 180px', minHeight: 44, padding: '8px 12px', borderRadius: 10, cursor: 'pointer', fontSize: 13, fontWeight: 600,
                  border: editScope === v ? '2px solid var(--role-color)' : '1px solid var(--border-color)',
                  background: editScope === v ? 'var(--bg-highlight)' : 'var(--bg-card)', color: 'var(--text-primary)' }}>{l}</button>
            ))}
          </div>
        )}

        {/* Step indicator — just 2 dots */}
        <div style={{ display: 'flex', justifyContent: 'center', gap: 8, marginBottom: 16 }}>
          {['What & When', 'Confirm'].map((label, i) => (
            <div key={i} style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <div style={{
                width: 24, height: 24, borderRadius: '50%', fontSize: 12, fontWeight: 600,
                display: 'flex', alignItems: 'center', justifyContent: 'center',
                background: step > i + 1 ? 'var(--role-color)' : step === i + 1 ? 'var(--role-color)' : 'var(--border-light)',
                color: step >= i + 1 ? 'var(--text-on-primary)' : 'var(--text-muted)',
              }}>
                {step > i + 1 ? '\u2713' : i + 1}
              </div>
              <span style={{ fontSize: 12, color: step === i + 1 ? 'var(--role-text)' : 'var(--text-muted)', fontWeight: step === i + 1 ? 600 : 400 }}>{label}</span>
              {i === 0 && <div style={{ width: 20, height: 1, background: 'var(--border-light)', margin: '0 4px' }}></div>}
            </div>
          ))}
        </div>

        {/* ═══════ STEP 1: What & When ═══════ */}
        {step === 1 && (
          <>
            {/* Care recipient */}
            {careRecipients.length > 1 && (
              <div style={{ marginBottom: 14 }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-tertiary)', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 6 }}>Who needs care?</div>
                <select className="modal-select" value={selectedRecipientId} onChange={(e) => setSelectedRecipientId(e.target.value)}>
                  <option value="">Select...</option>
                  {careRecipients.map(r => (
                    <option key={r.id} value={r.id}>{r.first_name} {r.last_name}</option>
                  ))}
                </select>
              </div>
            )}

            {/* Service type pills */}
            <div style={{ marginBottom: 16 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-tertiary)', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 6 }}>Type of care</div>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                {serviceOptions.map(opt => (
                  <button key={opt.value} type="button" onClick={() => setServiceType(opt.value)} style={pill(serviceType === opt.value)}>
                    {opt.label}
                  </button>
                ))}
              </div>
              {serviceType === 'other' && (
                <input type="text" value={otherCareText} onChange={(e) => setOtherCareText(e.target.value)}
                  placeholder="Describe the type of care needed..."
                  style={{ width: '100%', padding: '10px 12px', borderRadius: 8, border: '1px solid #ddd', fontSize: 14, marginTop: 8, boxSizing: 'border-box' }} />
              )}
            </div>

            {/* Date display — pre-selected from Schedule calendar */}
            <div style={{ marginBottom: 16 }}>
              <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-tertiary)', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 6 }}>Date</div>
              {date ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div style={{ flex: 1, padding: '10px 14px', background: 'var(--bg-primary)', border: '1px solid var(--border-light)', borderRadius: 10, fontSize: 15, fontWeight: 600, color: 'var(--role-text)' }}>
                    {(() => { const p = date.split('-').map(Number); return new Date(p[0], p[1]-1, p[2]).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' }); })()}
                  </div>
                  <button type="button" onClick={() => { onClose(); if (window.__navigateTo) window.__navigateTo('schedule'); }}
                    style={{ padding: '8px 12px', background: 'none', border: '1px solid #ddd', borderRadius: 8, fontSize: 12, color: 'var(--text-tertiary)', cursor: 'pointer', whiteSpace: 'nowrap' }}>
                    Change
                  </button>
                </div>
              ) : (
                <div style={{ padding: '14px', background: 'var(--color-warning-bg)', border: '1px solid #ffe082', borderRadius: 10, fontSize: 13, color: 'var(--text-brown)', textAlign: 'center' }}>
                  Please select a date from the calendar first.
                  <button type="button" onClick={() => { onClose(); if (window.__navigateTo) window.__navigateTo('schedule'); }}
                    style={{ display: 'block', margin: '8px auto 0', padding: '8px 20px', background: 'var(--accent-color)', color: 'var(--text-on-primary)', border: 'none', borderRadius: 8, fontSize: 13, fontWeight: 600, cursor: 'pointer' }}>
                    Go to Calendar
                  </button>
                </div>
              )}
              {/* Show existing sessions for selected date */}
              {date && sessionsByDate[date] && sessionsByDate[date].length > 0 && (
                <div style={{ marginTop: 8, padding: '8px 10px', background: 'var(--bg-highlight)', border: '1px solid var(--border-light)', borderRadius: 8 }}>
                  <div style={{ fontSize: 11, fontWeight: 600, color: 'var(--role-text)', marginBottom: 4 }}>Already scheduled:</div>
                  {sessionsByDate[date].sort((a, b) => (a.scheduled_time || '').localeCompare(b.scheduled_time || '')).map((s, si) => {
                    const t = s.scheduled_time ? (() => { const [h] = s.scheduled_time.split(':').map(Number); const ampm = h >= 12 ? 'p' : 'a'; const dh = h > 12 ? h - 12 : h === 0 ? 12 : h; return `${dh}${ampm}`; })() : '?';
                    const statusColors = { confirmed: 'var(--role-color)', in_progress: 'var(--color-warning)', completed: 'var(--text-secondary)', open: 'var(--accent-color)', requested: 'var(--accent-color)', pending: 'var(--accent-color)' };
                    const statusLabels = { confirmed: 'Confirmed', in_progress: 'In Progress', completed: 'Done', open: 'Requested', requested: 'Requested', pending: 'Pending' };
                    return (
                      <div key={si} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12, color: 'var(--text-secondary)', padding: '2px 0' }}>
                        <span style={{ fontWeight: 600, minWidth: 24 }}>{t}</span>
                        <span>{s.service_type || 'Care'}</span>
                        <span style={{ marginLeft: 'auto', fontSize: 10, fontWeight: 600, color: statusColors[s.status] || 'var(--text-muted)', textTransform: 'capitalize' }}>{statusLabels[s.status] || s.status}</span>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Time pills — scrollable with expandable 15-min sub-pills */}
            {date && (
              <div style={{ marginBottom: 16 }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-tertiary)', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 6 }}>Start time</div>
                {getTimeOptions().length === 0 ? (
                  <div style={{ padding: '10px 14px', background: 'var(--color-warning-bg)', border: '1px solid #ffe082', borderRadius: 8, fontSize: 13, color: 'var(--text-brown)' }}>
                    {'\u23F0'} No times available for today — please select a future date above.
                  </div>
                ) : (
                  <div ref={timeScrollRef} style={{ display: 'flex', gap: 6, overflowX: 'auto', paddingBottom: 4, scrollBehavior: 'smooth' }}>
                    {getTimeOptions().map(opt => {
                      const hourNum = parseInt(opt.val.split(':')[0]);
                      const isHourSelected = time && time.startsWith(opt.val.split(':')[0] + ':');
                      const isExactMatch = time === opt.val;
                      const isExpanded = expandedHour === hourNum;
                      return (
                        <div key={opt.val} style={{ display: 'flex', gap: 3, flexShrink: 0 }} data-time-selected={isHourSelected ? 'true' : 'false'}>
                          <button type="button" onClick={() => {
                            if (isExpanded) {
                              setExpandedHour(null);
                              setTime(opt.val);
                            } else {
                              setExpandedHour(hourNum);
                              if (!isHourSelected) setTime(opt.val);
                            }
                          }} style={{
                            ...pill(isHourSelected),
                            borderRadius: isExpanded ? '20px 8px 8px 20px' : 20,
                            paddingRight: isExpanded ? 10 : 14,
                          }}>
                            {opt.label}
                          </button>
                          {isExpanded && [15, 30, 45].map(mins => {
                            const subVal = `${String(hourNum).padStart(2,'0')}:${String(mins).padStart(2,'0')}`;
                            const isSubSelected = time === subVal;
                            const ampm = hourNum >= 12 ? 'p' : 'a';
                            const dh = hourNum > 12 ? hourNum - 12 : hourNum === 0 ? 12 : hourNum;
                            return (
                              <button key={subVal} type="button" onClick={() => { setTime(subVal); }}
                                style={{
                                  padding: '6px 8px', borderRadius: mins === 45 ? '8px 20px 20px 8px' : '8px', fontSize: 11, fontWeight: 600,
                                  cursor: 'pointer', whiteSpace: 'nowrap', flexShrink: 0, transition: 'all 0.15s',
                                  border: isSubSelected ? '2px solid #1b6b5a' : '1px solid #e0e0e0',
                                  background: isSubSelected ? 'var(--color-success-bg)' : 'var(--bg-surface)',
                                  color: isSubSelected ? 'var(--role-text-on-tint)' : 'var(--text-muted)',
                                  minWidth: 36,
                                }}>
                                :{String(mins).padStart(2,'0')}
                              </button>
                            );
                          })}
                        </div>
                      );
                    })}
                  </div>
                )}
                {time && (
                  <div style={{ marginTop: 6, fontSize: 12, color: 'var(--text-tertiary)' }}>
                    {(() => {
                      const h = parseInt(time.split(':')[0]);
                      const m = parseInt(time.split(':')[1]);
                      const dh = h > 12 ? h - 12 : h === 0 ? 12 : h;
                      const ampm = h >= 12 ? 'PM' : 'AM';
                      return `Selected: ${dh}:${String(m).padStart(2,'0')} ${ampm}`;
                    })()}
                    {expandedHour !== null && <span style={{ marginLeft: 8, color: 'var(--text-muted)' }}>(tap hour again to collapse)</span>}
                  </div>
                )}
              </div>
            )}

            {/* v1.150.0 — when it ends. The pills set the end from the start; the end can then be
                set to any quarter hour (4½ hr, ends 1:30 PM). */}
            {time && (
              <div style={{ marginBottom: 16 }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-tertiary)', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 6 }}>Ends</div>
                <TimeRange hideStart start={time} end={endTime} quick={[1, 2, 3, 4, 6, 8]}
                  labels={{ end: 'End time' }}
                  onChange={({ end, hours }) => { setEndTime(end); setDuration(hours != null ? String(hours) : ''); }} />
              </div>
            )}

            {/* Overlap warning */}
            {overlappingSessions.length > 0 && (
              <div style={{ marginBottom: 14, padding: '10px 12px', background: 'var(--color-warning-bg)', border: '1px solid #ffcc80', borderRadius: 8 }}>
                <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                  <span style={{ fontSize: 18, lineHeight: 1 }}>{'\u26A0\uFE0F'}</span>
                  <div>
                    <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--color-warning)', marginBottom: 4 }}>Time overlap detected</div>
                    <div style={{ fontSize: 12, color: 'var(--text-brown)', lineHeight: 1.4 }}>
                      This session ({formatTime12(time)} – {formatTime12((() => { const [h,m] = time.split(':').map(Number); const endMin = h*60+(m||0)+Number(duration)*60; return `${String(Math.floor(endMin/60)).padStart(2,'0')}:${String(endMin%60).padStart(2,'0')}`; })())}) overlaps with:
                    </div>
                    {overlappingSessions.map((s, si) => {
                      const sTime = s.scheduled_time ? formatTime12(s.scheduled_time) : '?';
                      const endH = s.scheduled_time ? (() => { const [h,m] = s.scheduled_time.split(':').map(Number); const endMin = h*60+(m||0)+(s.duration_hours||2)*60; return `${String(Math.floor(endMin/60)).padStart(2,'0')}:${String(endMin%60).padStart(2,'0')}`; })() : '';
                      return (
                        <div key={si} style={{ fontSize: 12, color: 'var(--text-brown)', marginTop: 3, paddingLeft: 4 }}>
                          {'\u2022'} {sTime}{endH ? ` – ${formatTime12(endH)}` : ''} — {(s.service_type || 'Care').replace('_', ' ')} ({s.status})
                        </div>
                      );
                    })}
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 6 }}>You can still proceed, but check that this doesn't create a scheduling conflict.</div>
                  </div>
                </div>
              </div>
            )}

            {/* Recurrence — only show if duration is selected */}
            {duration && (
              <div style={{ marginBottom: 12 }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-tertiary)', textTransform: 'uppercase', letterSpacing: 0.5, marginBottom: 6 }}>Repeat</div>
                <div style={{ display: 'flex', gap: 6 }}>
                  {[{ value: 'none', label: 'One-time' }, { value: 'weekly', label: 'Weekly' }, { value: 'biweekly', label: 'Biweekly' }, { value: 'days', label: 'Certain days' }].map(opt => (
                    <button key={opt.value} type="button" onClick={() => { setRecurrence(opt.value); if (opt.value !== 'days' && recurrenceWeeks === '1') setRecurrenceWeeks('2'); }} style={pill(recurrence === opt.value)}>
                      {opt.label}
                    </button>
                  ))}
                </div>
                {recurrence === 'days' && (
                  <div style={{ marginTop: 8 }}>
                    <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                      {[['mon', 'M'], ['tue', 'T'], ['wed', 'W'], ['thu', 'Th'], ['fri', 'F'], ['sat', 'Sa'], ['sun', 'Su']].map(([key, dayLabel]) => {
                        const on = recurrenceDays.indexOf(key) !== -1;
                        return (
                          <button key={key} type="button"
                            onClick={() => setRecurrenceDays((prev) => (
                              prev.indexOf(key) !== -1 ? prev.filter((k) => k !== key) : [...prev, key]
                            ))}
                            style={{ ...pill(on), minWidth: 42, padding: '8px 6px' }}>
                            {dayLabel}
                          </button>
                        );
                      })}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', marginTop: 6 }}>
                      {recurrenceDays.length === 0
                        ? 'Pick at least one day.'
                        : recurrenceWeeks === '1'
                          ? `Just the ${recurrenceDays.length} day${recurrenceDays.length === 1 ? '' : 's'} you picked, starting on the date above \u2014 offered as one request, nothing repeats.`
                          : `${recurrenceDays.length} day${recurrenceDays.length === 1 ? '' : 's'} a week \u00D7 ${recurrenceWeeks} weeks = ${recurrenceDays.length * parseInt(recurrenceWeeks, 10)} visits, offered as one request.`}
                    </div>
                  </div>
                )}
                {recurrence !== 'none' && (
                  <div style={{ marginTop: 8 }}>
                    <select className="modal-select" value={recurrenceWeeks} onChange={(e) => setRecurrenceWeeks(e.target.value)} style={{ fontSize: 13 }}>
                      {recurrence === 'days' && <option value="1">This week only</option>}
                      <option value="2">2 weeks</option>
                      <option value="4">4 weeks</option>
                      <option value="6">6 weeks</option>
                      <option value="8">8 weeks</option>
                      <option value="12">12 weeks</option>
                    </select>
                  </div>
                )}
              </div>
            )}

            {/* Short-notice banner */}
            {shortNotice && (
              <div style={{ background: 'var(--color-warning-bg)', border: '1px solid #ffcc80', borderRadius: 8, padding: '8px 12px', marginBottom: 12, display: 'flex', gap: 8, alignItems: 'center' }}>
                <span style={{ fontSize: 16 }}>{'\u26A1'}</span>
                <span style={{ fontSize: 12, color: 'var(--color-warning)', fontWeight: 600 }}>Short notice — 20% rush surcharge applies</span>
              </div>
            )}
          </>
        )}

        {/* ═══════ STEP 2: Caregiver + Confirm ═══════ */}
        {step === 2 && (
          <>
            {/* Compact booking summary at top.
                v1.105.83 — this was a hardcoded '#f0f7f5' while the text uses
                var(--text-primary), which is LIGHT in dark mode. Light on light: the whole
                strip read as a blank white banner and hid what you were actually booking.
                Both occurrences fixed, not just the reported one. Same family as the
                v1.105.2 dark-mode CSS work — a colour that is only correct in one theme. */}
            <div style={{ background: 'var(--bg-primary)', border: '1px solid var(--border-light)', padding: '10px 14px', borderRadius: 8, marginBottom: 16, fontSize: 13 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '4px 16px', color: 'var(--text-primary)' }}>
                <span><strong>{formatServiceType(resolvedServiceType)}</strong></span>
                <span>{(() => { const p = date.split('-').map(Number); return new Date(p[0], p[1]-1, p[2]).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' }); })()}</span>
                <span>{formatTime12(time)}</span>
                <span>{duration}h</span>
                {recurrence !== 'none' && <span style={{ color: 'var(--role-text)', fontWeight: 600 }}>{recurrence === 'weekly' ? 'Weekly' : recurrence === 'biweekly' ? 'Biweekly' : `${recurrenceDays.length}\u00D7/week`} x{recurrenceWeeks}</span>}
              </div>
            </div>

            {/* ── Who should come? (v1.151.0) — open request first, then a specific caregiver ── */}
            {hasCaregiverData && (
              <div role="radiogroup" aria-label="Who should come" style={{ display: 'flex', flexDirection: 'column', gap: 10, marginBottom: 14 }}>
                <button type="button" role="radio" aria-checked={whoMode === 'open'} data-testid="who-open"
                  onClick={() => { setWhoMode('open'); setSelectedCaregiver(null); setPrivateOnly(false); setInterviewRequired(false); }}
                  style={{ display: 'flex', gap: 12, alignItems: 'center', padding: 14, borderRadius: 14, cursor: 'pointer', textAlign: 'left',
                    background: 'var(--bg-card)', border: whoMode === 'open' ? '2px solid var(--role-color)' : '1px solid var(--border-color)' }}>
                  <span aria-hidden="true" style={{ width: 22, height: 22, borderRadius: 11, flexShrink: 0, boxSizing: 'border-box',
                    border: whoMode === 'open' ? '7px solid var(--role-color)' : '2px solid var(--text-muted)' }} />
                  <span style={{ display: 'flex', flexDirection: 'column' }}>
                    <span style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>Post as open request</span>
                    <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{recipientFirst ? `${recipientFirst}'s caregivers see it` : 'Caregivers see it'}; the first to accept gets it</span>
                  </span>
                </button>
                <button type="button" role="radio" aria-checked={whoMode === 'pick'} data-testid="who-pick"
                  onClick={() => { setWhoMode('pick'); if (!selectedCaregiver && bestCaregiver) setSelectedCaregiver(bestCaregiver); }}
                  style={{ display: 'flex', gap: 12, alignItems: 'center', padding: 14, borderRadius: 14, cursor: 'pointer', textAlign: 'left',
                    background: 'var(--bg-card)', border: whoMode === 'pick' ? '2px solid var(--role-color)' : '1px solid var(--border-color)' }}>
                  <span aria-hidden="true" style={{ width: 22, height: 22, borderRadius: 11, flexShrink: 0, boxSizing: 'border-box',
                    border: whoMode === 'pick' ? '7px solid var(--role-color)' : '2px solid var(--text-muted)' }} />
                  <span style={{ display: 'flex', flexDirection: 'column', flex: 1 }}>
                    <span style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>Offer to a specific caregiver</span>
                    <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>
                      {loadingCaregivers && !matchedCaregivers.length ? 'Finding caregivers…'
                        : bestCaregiver ? `Best match: ${bestCaregiver.name.split(' ')[0]} · free ${weekdayName || 'that day'}${bestCaregiver.rating ? ` · ★ ${Number(bestCaregiver.rating).toFixed(1)}` : ''}`
                        : 'Choose who to ask first'}
                    </span>
                  </span>
                </button>

                {whoMode === 'pick' && (() => {
                  const groups = [
                    { id: 'available', label: `Free ${weekdayName || 'that day'}` },
                    { id: 'off', label: `Usually off ${weekdayName ? weekdayName + 's' : 'that day'} · can still ask` },
                    { id: 'new', label: recipientFirst ? `New to ${recipientFirst}` : 'New caregivers' },
                    { id: 'lapsed', label: recipientFirst ? `Not with ${recipientFirst} lately` : 'Not lately', folded: true },
                    { id: 'booked', label: 'Already booked then' },
                  ];
                  const row = (cg) => {
                    const picked = selectedCaregiver?.caregiverId === cg.caregiverId;
                    const isBest = bestCaregiver && bestCaregiver.caregiverId === cg.caregiverId;
                    const booked = cg.group === 'booked';
                    const seen = lastSeenLabel(cg.lastCompleted);
                    const facts = [
                      cg.rating ? `★ ${Number(cg.rating).toFixed(1)}${cg.reviewCount ? ` (${cg.reviewCount})` : ''}` : 'No ratings yet',
                      cg.visitCount > 0 ? `${cg.visitCount} visit${cg.visitCount === 1 ? '' : 's'}${recipientFirst ? ' with ' + recipientFirst : ''}` : (cg.distance || null),
                      cg.visitCount > 0 && seen ? `seen ${seen}` : null,
                    ].filter(Boolean).join(' · ');
                    const bookedText = booked
                      ? (cg.booked && cg.booked.sameRecipient && cg.booked.time
                        ? `Booked with ${recipientFirst || 'them'} ${formatTime12(cg.booked.time)}`
                        : 'Booked elsewhere then')
                      : null;
                    return (
                      <button key={cg.caregiverId} type="button" disabled={booked} aria-pressed={picked}
                        data-testid={`cg-${cg.group}`}
                        onClick={() => { if (!booked) setSelectedCaregiver(cg); }}
                        style={{ display: 'flex', gap: 12, alignItems: 'center', padding: '10px 12px', borderRadius: 12, textAlign: 'left',
                          cursor: booked ? 'not-allowed' : 'pointer', opacity: booked ? 0.65 : 1,
                          background: picked ? 'var(--color-success-bg)' : 'var(--bg-card)',
                          border: picked ? '2px solid var(--role-color)' : '1px solid var(--border-color)' }}>
                        <VettedPhoto vetted={cg.vetted} size={40}>
                        {cg.photo
                          ? <img src={cg.photo} alt="" style={{ width: 40, height: 40, borderRadius: 20, objectFit: 'cover', flexShrink: 0 }} />
                          : <span aria-hidden="true" style={{ width: 40, height: 40, borderRadius: 20, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center',
                              background: 'var(--bg-primary)', color: 'var(--role-text)', fontWeight: 700, fontSize: 14, border: '1px solid var(--border-light)' }}>{initials(cg.name)}</span>}
                        </VettedPhoto>
                        <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                          <span style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)' }}>
                            {cg.name}
                            {isBest && <span style={{ marginLeft: 6, fontSize: 11, fontWeight: 700, color: 'var(--role-text)', background: 'var(--bg-card)', border: '1px solid var(--role-text)', padding: '1px 6px', borderRadius: 8 }}>BEST MATCH</span>}
                          </span>
                          <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{bookedText || facts}</span>
                        </span>
                        <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>{cg.dayRate ? `$${cg.dayRate}` : ''}</span>
                      </button>
                    );
                  };
                  return (
                    <div data-testid="ranked-list" style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 2 }}>
                      {loadingCaregivers && !matchedCaregivers.length && (
                        <div style={{ padding: 16, textAlign: 'center', color: 'var(--text-secondary)', fontSize: 13 }}>Finding caregivers{'…'}</div>
                      )}
                      {groups.map(g => {
                        const items = rankedCaregivers.filter(cg => cg.group === g.id);
                        if (!items.length) return null;
                        if (g.folded && !showLapsed && !items.some(cg => cg.caregiverId === selectedCaregiver?.caregiverId)) {
                          return (
                            <button key={g.id} type="button" onClick={() => setShowLapsed(true)}
                              style={{ minHeight: 44, borderRadius: 12, border: '1px dashed var(--border-color)', background: 'transparent', cursor: 'pointer',
                                display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, padding: '0 14px', color: 'var(--text-secondary)', fontSize: 14, fontWeight: 600 }}>
                              <span>{g.label} ({items.length})</span>
                              <span style={{ fontSize: 12, fontWeight: 500, color: 'var(--text-secondary)' }}>{items.map(cg => cg.name.split(' ')[0]).join(' · ')}</span>
                            </button>
                          );
                        }
                        return (
                          <React.Fragment key={g.id}>
                            <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: 0.4, textTransform: 'uppercase', padding: '6px 4px 0',
                              color: g.id === 'available' ? 'var(--role-text)' : 'var(--text-secondary)' }}>{g.label}</div>
                            {items.map(row)}
                          </React.Fragment>
                        );
                      })}
                      {!loadingCaregivers && !rankedCaregivers.length && (
                        <div style={{ padding: 12, fontSize: 13, color: 'var(--text-secondary)' }}>No caregivers to offer this to yet. Post it as an open request.</div>
                      )}
                      {selectedCaregiver && (
                        <label style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 14, color: 'var(--text-secondary)', padding: '6px 4px', cursor: 'pointer' }}>
                          <input type="checkbox" checked={!privateOnly} onChange={(e) => setPrivateOnly(!e.target.checked)}
                            style={{ width: 20, height: 20, margin: 0, accentColor: 'var(--role-color)' }} />
                          If {selectedCaregiver.name.split(' ')[0]} says no, post it as open
                        </label>
                      )}
                      {selectedCaregiver && !selectedCaregiver.available && localAvgRate && (
                        <div style={{ fontSize: 12, color: 'var(--text-secondary)', padding: '0 4px' }}>
                          {selectedCaregiver.name.split(' ')[0]} isn{'’'}t on schedule then. A higher rate makes a yes more likely.{' '}
                          <button type="button" onClick={() => setProposedRate(String(Math.round(localAvgRate * 1.25)))}
                            style={{ background: 'none', border: 'none', color: 'var(--role-text)', fontWeight: 700, cursor: 'pointer', fontSize: 12, textDecoration: 'underline', padding: 0 }}>
                            Offer ${Math.round(localAvgRate * 1.25)}/hr
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })()}
              </div>
            )}

            {/* ── During this visit: the person's own appointments (v1.151.0) ── */}
            {eventsDuringVisit.length > 0 && (
              <div data-testid="events-during" style={{ marginBottom: 14, padding: '12px 14px', borderRadius: 14, background: 'var(--color-warning-bg)', border: '1px solid var(--color-warning)' }}>
                <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: 0.4, color: 'var(--text-primary)', marginBottom: 6 }}>DURING THIS VISIT</div>
                {eventsDuringVisit.map(ev => {
                  const on = rideEventIds.includes(ev.id);
                  return (
                    <div key={ev.id} style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '6px 0' }}>
                      <div style={{ flex: 1, minWidth: 0 }}>
                        <div style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-primary)' }}>{ev.title}{ev.event_time ? ` · ${formatTime12(ev.event_time)}` : ''}</div>
                        {ev.location && <div style={{ fontSize: 12, color: 'var(--text-secondary)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{ev.location}</div>}
                      </div>
                      <button type="button" aria-pressed={on}
                        onClick={() => setRideEventIds(on ? rideEventIds.filter(id => id !== ev.id) : [...rideEventIds, ev.id])}
                        style={{ minHeight: 36, padding: '0 12px', borderRadius: 18, cursor: 'pointer', fontSize: 13, fontWeight: 700,
                          background: on ? 'var(--role-color)' : 'var(--bg-card)', color: on ? 'var(--text-on-primary)' : 'var(--text-primary)',
                          border: on ? '1px solid var(--role-color)' : '1px solid var(--border-color)' }}>
                        {on ? '✓ Needs a ride' : 'Needs a ride?'}
                      </button>
                    </div>
                  );
                })}
                {rideEventIds.length > 0 && <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 4 }}>The ride goes in the caregiver{'’'}s notes for this visit.</div>}
              </div>
            )}

            {/* ── Your offer — remembered on your account (v1.151.0) ── */}
            <div style={{ marginBottom: 14, padding: '12px 14px', borderRadius: 14, background: 'var(--bg-card)', border: '1px solid var(--border-color)' }}>
              {!editingRate ? (
                <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                  <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 12, fontWeight: 700, letterSpacing: 0.4, color: 'var(--text-secondary)' }}>YOUR OFFER</div>
                    <div style={{ fontSize: 15, fontWeight: 700, color: 'var(--text-primary)', marginTop: 2 }}>
                      {proposedRate ? `$${proposedRate}/hr` : 'Caregiver’s own rate'}
                      {proposedRate && savedOfferRate && Number(proposedRate) === savedOfferRate && <span style={{ fontWeight: 500, color: 'var(--text-secondary)' }}> {'·'} your usual</span>}
                    </div>
                    {shortNotice && <div style={{ fontSize: 12, color: 'var(--text-primary)', marginTop: 2, fontWeight: 600 }}>{'\u26A1'} Short notice: +20% rush added</div>}
                  </div>
                  <button type="button" onClick={() => { setRateDraft(proposedRate || (localAvgRate ? String(localAvgRate) : '')); setEditingRate(true); }}
                    style={{ minHeight: 44, padding: '0 14px', borderRadius: 10, border: '1px solid var(--border-color)', background: 'var(--bg-surface)', color: 'var(--text-primary)', fontWeight: 600, fontSize: 14, cursor: 'pointer' }}>
                    Change
                  </button>
                </div>
              ) : (
                <div>
                  <label htmlFor="offer-rate" style={{ fontSize: 12, fontWeight: 700, letterSpacing: 0.4, color: 'var(--text-secondary)' }}>YOUR OFFER PER HOUR</label>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 }}>
                    <span style={{ fontSize: 16, fontWeight: 600, color: 'var(--text-secondary)' }}>$</span>
                    <input id="offer-rate" type="number" inputMode="numeric" step="1" min="15" max="500" value={rateDraft}
                      onChange={(e) => setRateDraft(e.target.value)}
                      style={{ width: 80, padding: '8px', borderRadius: 8, border: '2px solid var(--role-color)', fontSize: 16, fontWeight: 600, textAlign: 'center', background: 'var(--bg-surface)', color: 'var(--text-primary)' }} />
                    <button type="button" onClick={() => {
                        const v = parseFloat(rateDraft);
                        if (v >= 15 && v <= 500) {
                          setProposedRate(String(Math.round(v)));
                          if (window.__setUiPref) window.__setUiPref('booking.offerRate', Math.round(v));
                        }
                        setEditingRate(false);
                      }}
                      style={{ minHeight: 44, padding: '0 16px', borderRadius: 10, border: 'none', background: 'var(--role-color)', color: 'var(--text-on-primary)', fontWeight: 700, fontSize: 14, cursor: 'pointer' }}>
                      Done
                    </button>
                  </div>
                  <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 6 }}>
                    {localAvgRate ? `Local average $${localAvgRate}/hr. ` : ''}We{'’'}ll start your next request here too.
                  </div>
                </div>
              )}
            </div>

            {/* ── Notes for the caregiver ── */}
            <div style={{ marginBottom: 12 }}>
              <label htmlFor="caregiver-notes" style={{ display: 'block', fontSize: 12, fontWeight: 700, color: 'var(--text-secondary)', letterSpacing: 0.4, marginBottom: 4 }}>NOTES FOR CAREGIVER (OPTIONAL)</label>
              <textarea id="caregiver-notes" className="modal-textarea" value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="Any special notes..." rows={2} style={{ fontSize: 13 }}></textarea>
            </div>

            {/* ── Intro call: only the first time this caregiver and this person meet ── */}
            {showInterview && (
              <div style={{ marginBottom: 12, padding: '10px 12px', background: 'var(--bg-card)', borderRadius: 12, border: '1px solid var(--border-color)' }}>
                <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, cursor: 'pointer' }}>
                  <span>
                    <span style={{ display: 'block', fontSize: 14, fontWeight: 600, color: 'var(--text-primary)' }}>Intro call first</span>
                    <span style={{ display: 'block', fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>{selectedCaregiver.name.split(' ')[0]} hasn{'’'}t cared for {recipientFirst || 'them'} yet. A 5-minute video or audio call before the visit.</span>
                  </span>
                  <input type="checkbox" checked={interviewRequired} onChange={(e) => setInterviewRequired(e.target.checked)}
                    style={{ width: 22, height: 22, margin: 0, accentColor: 'var(--role-color)', flexShrink: 0 }} />
                </label>
                {interviewRequired && (
                  <div style={{ marginTop: 8, display: 'flex', gap: 6 }}>
                    {[{ v: 'video', l: 'Video' }, { v: 'audio', l: 'Audio' }].map(opt => (
                      <button key={opt.v} type="button" onClick={() => setInterviewType(opt.v)} style={pill(interviewType === opt.v)}>{opt.l}</button>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* ── More options: overtime ── */}
            <button type="button" aria-expanded={showMoreOptions} onClick={() => setShowMoreOptions(!showMoreOptions)}
              style={{ minHeight: 44, background: 'none', border: 'none', color: 'var(--role-text)', fontWeight: 600, fontSize: 14, cursor: 'pointer', textAlign: 'left', padding: '0 2px', marginBottom: 6 }}>
              {showMoreOptions ? 'Fewer options' : `More options · ${flexTiming === 'strict' ? 'Strict end' : flexTiming === 'open' ? 'Open-ended (+2 hrs)' : 'Flexible overtime (+30 min)'}`}
            </button>
            {showMoreOptions && (
              <div style={{ marginBottom: 12, padding: '10px 12px', background: 'var(--bg-card)', borderRadius: 12, border: '1px solid var(--border-color)' }}>
                <div style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', marginBottom: 6 }}>Overtime</div>
                <div style={{ display: 'flex', gap: 6 }}>
                  {[
                    { id: 'strict', label: 'Strict', desc: 'End on time' },
                    { id: 'flexible', label: 'Flexible', desc: 'Up to +30 min' },
                    { id: 'open', label: 'Open-ended', desc: 'Up to +2 hrs' },
                  ].map(opt => (
                    <button key={opt.id} type="button" aria-pressed={flexTiming === opt.id} onClick={() => setFlexTiming(opt.id)} style={{
                      flex: 1, padding: '8px 6px', borderRadius: 8, cursor: 'pointer', textAlign: 'center',
                      border: flexTiming === opt.id ? '2px solid var(--role-color)' : '1px solid var(--border-color)',
                      background: 'transparent',
                    }}>
                      <div style={{ fontSize: 12, fontWeight: 700, color: flexTiming === opt.id ? 'var(--role-text)' : 'var(--text-primary)' }}>{opt.label}</div>
                      <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>{opt.desc}</div>
                    </button>
                  ))}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 6 }}>
                  {flexTiming === 'strict' ? 'Caregiver checks out at the scheduled end time. No overtime charges.' :
                   flexTiming === 'flexible' ? 'Caregiver can stay up to 30 extra minutes if needed. Overtime billed in 5-min increments at the same rate.' :
                   'Caregiver can stay up to 2 extra hours. Overtime billed in 5-min increments.'}
                </div>
              </div>
            )}

            {/* ── You pay: one line, details on tap ── */}
            {displayCost && (
              <div style={{ marginBottom: 8, padding: '10px 12px', background: 'var(--bg-card)', border: '1px solid var(--border-color)', borderRadius: 10, fontSize: 13 }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: 15, color: 'var(--text-primary)' }}>
                  <span>You pay {'·'} {duration} hr{Number(duration) === 1 ? '' : 's'}</span>
                  <span style={{ fontWeight: 700 }}>
                    ${(displayCost.familyTotal || displayCost.total).toFixed(2)}
                    <button type="button" aria-expanded={showCostDetail} onClick={() => setShowCostDetail(!showCostDetail)}
                      style={{ marginLeft: 8, background: 'none', border: 'none', color: 'var(--role-text)', fontWeight: 600, fontSize: 13, cursor: 'pointer', padding: 0 }}>
                      {showCostDetail ? 'Hide' : 'Details'}
                    </button>
                  </span>
                </div>
                {showCostDetail && (
                  <div style={{ marginTop: 6, borderTop: '1px solid var(--border-light)', paddingTop: 6 }}>
                    {displayCost.tierBreakdown?.map((t, i) => {
                      const tierLabel = t.tier === 'daytime' ? 'Day' : t.tier === 'nighttime' ? 'Eve' : 'Night';
                      return (
                        <div key={i} style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-secondary)', marginBottom: 2 }}>
                          <span>{t.hours}h {tierLabel} @ ${t.rate}/hr</span><span>${t.amount.toFixed(2)}</span>
                        </div>
                      );
                    })}
                    {displayCost.surcharge > 0 && (
                      <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-primary)', fontWeight: 600, marginBottom: 2 }}>
                        <span>{'\u26A1'} Rush fee</span><span>+${displayCost.surcharge.toFixed(2)}</span>
                      </div>
                    )}
                    {displayCost.platformFee > 0 && (
                      <div style={{ display: 'flex', justifyContent: 'space-between', color: 'var(--text-secondary)', marginBottom: 2 }}>
                        <span>Service fee ({displayCost.platformFeePercent || 20}%)</span><span>${((displayCost.platformFee || 0) - (displayCost.surchargeBreakdown?.platform || 0)).toFixed(2)}</span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}

            {!selectedCaregiver && !hasCaregiverData && (
              <div style={{ padding: 10, background: 'var(--color-warning-bg)', borderRadius: 8, fontSize: 12, color: 'var(--text-brown)', marginBottom: 8 }}>
                Your care request will be posted as open. Caregivers in your area can respond.
              </div>
            )}
          </>
        )}

        {submitError && (
          <div style={{ marginTop: 8, padding: 8, background: 'var(--color-error-bg)', borderRadius: 8, fontSize: 13, color: 'var(--color-error)' }}>{submitError}</div>
        )}

        {/* Navigation buttons */}
        <div style={{ display: 'flex', gap: 12, marginTop: 20 }}>
          <button className="btn btn-outline" onClick={() => step > 1 ? setStep(step - 1) : onClose()}>
            {step === 1 ? 'Cancel' : 'Back'}
          </button>
          {step === 1 && (
            <div style={{ flex: 1 }}>
              <button className="btn btn-primary" disabled={!step1Complete} onClick={() => setStep(2)} style={{ width: '100%' }}>
                Next
              </button>
              {!step1Complete && (
                <div style={{ fontSize: 12, color: '#e67e22', textAlign: 'center', marginTop: 8, fontWeight: 600, padding: '6px 10px', background: 'rgba(230,126,34,0.1)', borderRadius: 8 }}>
                  {!serviceType ? '\u261D Select a care type above, or choose "Other" and leave instructions for the caregiver' : (serviceType === 'other' && !otherCareText.trim()) ? 'Describe the care type above' : !date ? 'Pick a date' : !time ? 'Pick a start time' : !duration ? 'Pick when it ends' : 'Complete all fields above'}
                </div>
              )}
            </div>
          )}
          {step === 2 && (
            <button className="btn btn-primary" onClick={handleSubmit} disabled={whoMode === 'pick' && !selectedCaregiver && !editDraft}>
              {editDraft ? 'Save changes' : (whoMode === 'pick' && !selectedCaregiver) ? 'Choose a caregiver' : (selectedCaregiver ? `Offer to ${selectedCaregiver.name.split(' ')[0]}${proposedRate ? ` \u00B7 $${proposedRate}/hr` : ''}` : 'Post open request')}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
