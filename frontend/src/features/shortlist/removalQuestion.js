/** Saved notes are kept by the server; typed, unsaved text is not. */
export const removalQuestion = (name, hasDraft = false) =>
  `Remove ${name} from your organization's shortlist? ${
    hasDraft
      ? 'Your unsaved note will be discarded. Saved notes are kept, and return if you save them again.'
      : 'Notes are kept, and return if you save them again.'
  }`;
