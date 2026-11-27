/**
 * The ProofWork skill taxonomy (R1, docs/evidence-rules.md §9). This file is the
 * source of truth until the admin UI exists (Phase 13). Load it with:
 *
 *   npm run seed:skills
 *
 * Rules:
 * - Never remove an entry. To retire a skill, set status: 'INACTIVE' (existing claims
 *   and evidence stay intact and readable; it just can't be newly claimed).
 * - Never change a slug: claims, evidence and URLs refer to it.
 * - Trees & Graphs stays one topic until there are enough challenges to evidence
 *   each separately (E8 coverage rule).
 */
export const SKILLS = [
  // ---- Language (evidence comes from the submission language, E3) ----
  {
    slug: 'cpp',
    name: 'C++',
    kind: 'LANGUAGE',
    category: 'Languages',
    languageKey: 'cpp17',
    aliases: ['cpp', 'c plus plus'],
    description: 'Writing correct, efficient programs in modern C++ (C++17).',
  },

  // ---- Umbrella (tagged on every challenge) ----
  {
    slug: 'dsa',
    name: 'Data Structures & Algorithms',
    kind: 'UMBRELLA',
    category: 'Algorithms & Data Structures',
    aliases: ['DSA', 'algorithms', 'data structures'],
    description:
      'Choosing and implementing the right data structures and algorithms to solve problems.',
  },

  // ---- Topics (assessed by challenges) ----
  {
    slug: 'arrays-hashing',
    name: 'Arrays & Hashing',
    kind: 'TOPIC',
    category: 'Algorithms & Data Structures',
    aliases: ['arrays', 'hashing', 'hash map', 'hash table'],
    description: 'Array manipulation, prefix sums and hash-based lookups.',
  },
  {
    slug: 'strings',
    name: 'Strings',
    kind: 'TOPIC',
    category: 'Algorithms & Data Structures',
    aliases: ['string manipulation'],
    description: 'Parsing, matching and transforming text efficiently.',
  },
  {
    slug: 'sorting-binary-search',
    name: 'Sorting & Binary Search',
    kind: 'TOPIC',
    category: 'Algorithms & Data Structures',
    aliases: ['sorting', 'binary search'],
    description: 'Sorting-based approaches and binary search, including searching on the answer.',
  },
  {
    slug: 'two-pointers-sliding-window',
    name: 'Two Pointers & Sliding Window',
    kind: 'TOPIC',
    category: 'Algorithms & Data Structures',
    aliases: ['two pointers', 'sliding window'],
    description: 'Linear-time techniques over sequences using moving indices and windows.',
  },
  {
    slug: 'linear-data-structures',
    name: 'Linear Data Structures',
    kind: 'TOPIC',
    category: 'Algorithms & Data Structures',
    aliases: ['stack', 'stacks', 'queue', 'queues', 'linked list', 'linked lists'],
    description: 'Stacks, queues and linked lists, and the problems they solve.',
  },
  {
    slug: 'trees-graphs',
    name: 'Trees & Graphs',
    kind: 'TOPIC',
    category: 'Algorithms & Data Structures',
    aliases: ['trees', 'graphs', 'binary tree', 'bfs', 'dfs'],
    description: 'Tree and graph traversal, shortest paths and related algorithms.',
  },
  {
    slug: 'dynamic-programming',
    name: 'Dynamic Programming',
    kind: 'TOPIC',
    category: 'Algorithms & Data Structures',
    aliases: ['DP', 'memoization'],
    description: 'Breaking problems into overlapping subproblems and reusing their solutions.',
  },

  // ---- Claim-only (no challenges yet: "not yet assessable") ----
  {
    slug: 'java',
    name: 'Java',
    kind: 'CLAIM_ONLY',
    category: 'Languages',
    aliases: [],
    description: 'Programming in Java.',
  },
  {
    slug: 'python',
    name: 'Python',
    kind: 'CLAIM_ONLY',
    category: 'Languages',
    aliases: ['py'],
    description: 'Programming in Python.',
  },
  {
    slug: 'javascript',
    name: 'JavaScript',
    kind: 'CLAIM_ONLY',
    category: 'Languages',
    aliases: ['JS', 'ECMAScript'],
    description: 'Programming in JavaScript.',
  },
  {
    slug: 'react',
    name: 'React',
    kind: 'CLAIM_ONLY',
    category: 'Web Development',
    aliases: ['React.js', 'ReactJS'],
    description: 'Building user interfaces with React.',
  },
  {
    slug: 'nodejs',
    name: 'Node.js',
    kind: 'CLAIM_ONLY',
    category: 'Web Development',
    aliases: ['Node', 'NodeJS'],
    description: 'Server-side JavaScript with Node.js.',
  },
  {
    slug: 'mongodb',
    name: 'MongoDB',
    kind: 'CLAIM_ONLY',
    category: 'Databases',
    aliases: ['Mongo'],
    description: 'Modelling and querying data in MongoDB.',
  },
  {
    slug: 'sql',
    name: 'SQL',
    kind: 'CLAIM_ONLY',
    category: 'Databases',
    aliases: ['relational databases'],
    description: 'Querying relational databases with SQL.',
  },
  {
    slug: 'dbms',
    name: 'Database Management Systems',
    kind: 'CLAIM_ONLY',
    category: 'CS Fundamentals',
    aliases: ['DBMS'],
    description: 'Database concepts: normalization, transactions, indexing.',
  },
  {
    slug: 'operating-systems',
    name: 'Operating Systems',
    kind: 'CLAIM_ONLY',
    category: 'CS Fundamentals',
    aliases: ['OS'],
    description: 'Processes, memory, scheduling and concurrency.',
  },
  {
    slug: 'computer-networks',
    name: 'Computer Networks',
    kind: 'CLAIM_ONLY',
    category: 'CS Fundamentals',
    aliases: ['CN', 'networking'],
    description: 'Network layers, protocols and how the internet works.',
  },
  {
    slug: 'git',
    name: 'Git',
    kind: 'CLAIM_ONLY',
    category: 'Tools',
    aliases: ['version control'],
    description: 'Version control with Git.',
  },
];
