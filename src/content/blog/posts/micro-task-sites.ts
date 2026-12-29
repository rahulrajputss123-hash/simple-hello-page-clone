import type { BlogPost } from "../types";

const post: BlogPost = {
  slug: "micro-task-sites",
  title: "Micro Task Sites: What They Pay and How They Work",
  metaTitle: "Micro Task Sites: What They Pay and How They Work",
  description:
    "See how micro task sites work, what different tasks pay, how payouts differ and what to check before you join one.",
  publishedAt: "2027-01-01",
  updatedAt: "2027-01-01",
  author: { name: "Rahul Rajput" },
  category: "Guides",
  tags: ["micro task sites", "micro tasks", "payouts", "beginners"],
  intro:
    "Micro task sites pay you a reward for completing small online actions. Pay ranges from cents for a simple signup to several dollars or more for longer offers. This guide shows how they work and how to choose one. CashGPT is our own platform, so we use it as the example.",
  sections: [
    {
      heading: "How micro task sites work",
      paragraphs: [],
      blocks: [
        {
          type: "ol",
          items: [
            "An advertiser or business lists an action it wants completed.",
            "You pick a task and follow its steps.",
            "The completion is checked, either automatically or through the proof you submit.",
            "Once approved, the reward is added to your balance.",
            "You withdraw after reaching the minimum.",
          ],
        },
        {
          type: "p",
          text: "New to this? Start with our [beginner’s guide to micro jobs online](/blog/micro-jobs-online).",
        },
      ],
    },
    {
      heading: "What different tasks pay",
      paragraphs: [],
      blocks: [
        {
          type: "table",
          caption: "What different micro task types pay",
          headers: ["Task type", "What you do", "How pay usually compares"],
          rows: [
            ["Signup or email confirmation", "Register and verify", "Low, often cents"],
            ["App install", "Install and follow steps", "Low to medium"],
            ["Trial or verification", "Start a trial or verify identity", "Medium to high, may cost money"],
            ["Game milestones", "Reach set levels", "Can be high, takes more time"],
            ["Surveys", "Answer questions", "Usually small, you may not qualify"],
          ],
        },
        {
          type: "p",
          text: "Rewards depend on your country, device and the advertiser. A high reward often requires every step to be completed.",
        },
      ],
    },
    {
      heading: "What to check before you join a site",
      paragraphs: [],
      blocks: [
        {
          type: "ul",
          items: [
            "Clear requirements: you can read every step before starting.",
            "Approval method: you know whether proof is needed.",
            "Minimum withdrawal: low enough for you to reach.",
            "Fees: any deduction is shown before you cash out.",
            "Payout methods: at least one works in your country.",
            "Support and policies: terms, privacy policy and a contact option are public.",
          ],
        },
        { type: "p", text: "Avoid sites that ask you to pay to join or promise large daily earnings." },
      ],
    },
    {
      heading: "Example: CashGPT",
      paragraphs: [],
      blocks: [
        {
          type: "p",
          text: "CashGPT lists tasks and offers such as signups, app installs, trials, games and surveys. Some tasks need proof and others are auto-approved.",
        },
        {
          type: "p",
          text: "Payout options include PayPal, bank transfer, gift cards and crypto. The minimum withdrawal starts at $5, but some methods such as Bitcoin and Ethereum have a higher minimum. Crypto payouts also carry a network fee. Check the withdrawal screen for the amount that applies to you.",
        },
      ],
    },
  ],
  faq: [
    {
      question: "Are micro task sites free to join?",
      answer: "Joining CashGPT is free. Some individual offers may require a purchase, so read the terms first.",
    },
    {
      question: "Which tasks pay the most?",
      answer:
        "Longer offers, such as game milestones or verified signups, usually pay more than simple tasks. They also take more effort.",
    },
    {
      question: "Why was my task not approved?",
      answer: "Common reasons are a missed step, unclear proof, a VPN or an offer you had already used.",
    },
  ],
  closing: {
    heading: "Get started",
    paragraphs: [],
    blocks: [
      { type: "p", text: "[Create your free CashGPT account](/) and try one simple task first." },
    ],
  },
  related: ["micro-jobs-online", "paid-per-click-sites"],
};

export default post;
