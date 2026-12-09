function validateJobDescription(description) {
  const descriptionWords = String(description || '').match(/[a-z]{2,}/gi) || [];
  if (descriptionWords.length < 4 || new Set(descriptionWords.map((word) => word.toLowerCase())).size < 3) {
    return 'Please write a clear job description using complete, meaningful details.';
  }
  return null;
}

function validatePublishedBudget(min, max) {
  if (min === undefined && max === undefined) return 'Please set a budget before publishing the job.';
  return null;
}

function validatePublishedJobDates(startDate, deadline, now = new Date()) {
  if (!deadline) return 'Please set an end date before publishing the job.';
  const today = now.toISOString().slice(0, 10);
  if (startDate && startDate.toISOString().slice(0, 10) < today) return 'The start date cannot be in the past.';
  if (deadline.toISOString().slice(0, 10) < today) return 'The end date cannot be in the past.';
  if (startDate && deadline < startDate) return 'The end date must be after the start date.';
  return null;
}

module.exports = { validateJobDescription, validatePublishedBudget, validatePublishedJobDates };
