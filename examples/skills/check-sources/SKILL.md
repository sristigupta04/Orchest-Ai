---
name: check-sources
description: Checks facts from the web before answering. Use it for every question about current facts, numbers, prices, dates, rules or news.
allowed-tools: web_search
metadata:
  input-contract: One question about facts that can change over time.
  output-contract: The answer, then a "Sources" list with every source that gives a value, then a "Sources disagree" line.
---

# Check sources

1. Search the web for the question.
2. Go through every result. For each one, note the value it gives and its date. Do not skip results that differ from the others.
3. Compare the values.
4. Choose the value from the most official and most recent source. Official means the organization that decides the fact, for example a central bank for an interest rate. Blogs, social media posts and sales pages are weak sources.
5. Write the answer.

The answer must contain these three parts:

- **Answer:** the value and the date it applies from.
- **Sources:** one line for each result that gives a value, with its link, its value and its date.
- **Sources disagree:** write "No" only if all values are the same. Otherwise name each source with a different value and say which value it gives and why you did not use it.

If no official source is in the results, say so.
