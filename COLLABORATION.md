# Final Project Collaboration Report

CS 452 · Campaign Image Finder · December 10, 2026

## Overview

My project, Campaign Image Finder, reads my D&D campaign notes from Google Docs, uses Claude to identify the entities that need an image, and searches the web to help me quickly find and save artwork for my virtual tabletop.

I spent 3 hours collaborating on my final project, meeting the requirements outlined. One hour of that time was spent with peers in class, and two hours were spent demoing the app to a friend of mine who is also a CS major and a dungeon master (exactly the kind of person the app is built for).

| Date | Activity | With | Hours |
| --- | --- | --- | --- |
| Dec 7, 2026 | Watched final project presentations in class | Classmates | 1 |
| Dec 10, 2026 | Demoed the app and got feedback | A friend (CS major and DM) | 2 |
| | **Total** | | **3** |

## Session 1: Class presentations, Dec 7

In class on Dec 7, I spent an hour with classmates listening to several final project presentations. I was inspired and impressed by their applications, tech stack choices, and answers to questions, and I took note of a few patterns I wanted to bring into my own project. For example, a few of the presentations reminded me to spend some time making sure my app's layout adapts well to narrow displays, even if it probably won't be running on mobile any time soon.

## Session 2: Demo and feedback from a fellow DM, Dec 10

On Dec 10, I spent 2 hours showing the working app to a friend of mine who is a CS major and runs his own D&D games, so he could judge it both as a developer and as a potential user. He asked a lot of good questions about what the app could do, and we made some plans for the adjustments it would need to work for him as well.

His suggestions and questions:

**Hosting it for mobile.** Although I wouldn't make a proper mobile app from this project, he pointed out that it wouldn't be too hard to host the site and support mobile that way. He's right that the interface is already a web page, so a phone could use it with some layout work. The harder part is that the app assumes it's running for one person on one computer, so hosting it would mean adding accounts, a Google sign-in per user, and somewhere online to keep the images.

**Automatic image fetching.** He asked if the app could automatically fetch images when a sync pulls in a new entity with a decent description. It can't yet, but it's closer than it sounds, since batch search can already run searches for a whole tab in the background. A sync could just kick off a batch for its new entries. I'd want a cap on it, though, because a first sync of a big doc can find hundreds of entries, and every search costs a little.

**Learning my preferences.** He asked whether the app learns my preferences. It does in some small ways: it remembers suggestions I've rejected, keeps dismissed entries dismissed, and never undoes my changes during a sync. It doesn't learn anything from the images I pick, even though it already records which ones I kept and rejected. Feeding that history back into how Claude writes search queries seems like a fun next step.

**Custom categories.** He asked about the option to add custom entity categories. The five categories are baked into pretty much every layer of the app, from the database constraints to the extraction prompt to the tabs, so this would be a bigger change. It would make a good database exercise, though: the fixed list would become a table of categories for each campaign, each with its own definition for Claude.

**Any image generator.** He recommended that my future plans for AI image generation be implementation-agnostic and support any of the image generators out there. I think this is a great idea because I don't really know the tradeoffs between the various generators yet. Brave and Openverse already plug into the app the same way, so each generator could just be one more source.

**Other virtual tabletops.** He recommended supporting exports to applications like Roll20 and Fantasy Grounds, not just Foundry VTT. Fantasy Grounds also reads images from folders on your computer, so that should mostly be a matter of copying files into a different folder layout. Roll20 runs in the browser, so the simplest version there would probably be a zip of images to upload by hand.

## How others contributed to my project

My classmates' presentations gave me ideas and reminders for my own app, like the one about narrow displays above.

My friend helped out with my project in more direct ways. For one, he helped me explain my app better than I had been able to in conversation with Claude. His suggestions above also gave me a much clearer list of what it would take for the app to be useful to other DMs, and several of them are now on my list for future work.

## How I contributed to others' success

Honestly, I didn't contribute much to my classmates on Dec 7 beyond being an attentive audience for their presentations.

The main way I contributed to someone else's success was in building an app my friend might actually use and find helpful. There's still some work to be done to make the app useful to more people than just me, especially supporting other kinds of document sources and AI APIs. (My friend, for example, would probably use an OpenAI API.)

## Reflection

I definitely could have gotten more from my classmates and contributed more to their projects as well. I had to deal with the consequences of being a bit behind in the class and starting the project late, as well as being sick for much of the last week of classes. If I were doing a final project for this class again, I would do what I needed to in order to engage more fully with my peers' process, since we share the valuable context of the same instruction and similar goals.

Sharing my project with a friend, especially once it had reached a fairly polished state, was great for a number of reasons. For one thing, it got me even more excited about the app than I already was, since he thought it was cool. My own vision for future functionality and use cases also expanded the more I talked about the app and answered his questions. Discussing it with a friend helped me see some of the app's limitations, too. If I were doing something like this again, I would probably have a discussion like this around the halfway point of the project as well, before too much of the functionality was settled.
