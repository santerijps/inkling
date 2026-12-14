// Built-in word lists. Hosts can add their own words on top, or use only theirs.

const EVERYDAY = `umbrella, toothbrush, ladder, bicycle, lamp, sofa, scissors, mirror, pillow,
backpack, candle, clock, glasses, key, door, window, chair, bucket, sock, shoe, hat,
kite, balloon, guitar, camera, phone, laptop, book, pencil, envelope, stamp, wallet,
bridge, house, tent, rocket, train, car, boat, airplane, tractor, helmet, crown, ring,
anchor, magnet, light bulb, toilet, bathtub, fridge, oven, fork, spoon, teapot, mug`;

const ANIMALS = `giraffe, elephant, penguin, octopus, snail, turtle, rabbit, kangaroo, zebra,
lion, tiger, monkey, owl, eagle, parrot, flamingo, dolphin, whale, shark, crab,
jellyfish, frog, snake, crocodile, spider, butterfly, bee, ant, ladybug, horse, cow,
pig, sheep, goat, chicken, duck, mouse, cat, dog, bat, camel, hedgehog, squirrel,
fox, wolf, bear, panda, koala, seal, starfish, peacock, sloth, llama, hippo`;

const FOOD = `pizza, hamburger, hot dog, banana, apple, pineapple, watermelon, cherry,
strawberry, grapes, carrot, broccoli, corn, mushroom, potato, onion, egg, bread,
cheese, sandwich, taco, sushi, noodles, popcorn, ice cream, cupcake, cake, donut,
cookie, pancake, waffle, croissant, pretzel, lemon, avocado, coconut, peanut,
chocolate, candy, lollipop, soup, salad, pie, honey, milk, coffee, tea, juice`;

const ACTIONS = `swimming, sleeping, dancing, singing, running, jumping, reading, cooking,
fishing, juggling, climbing, painting, skiing, surfing, sneezing, yawning, crying,
laughing, waving, clapping, knitting, digging, flying, skating, bowling, camping,
gardening, sweeping, shouting, whistling`;

const split = (s: string) =>
	s
		.split(",")
		.map((w) => w.trim())
		.filter(Boolean);

const LISTS = {
	everyday: { name: "Everyday things", words: split(EVERYDAY) },
	animals: { name: "Animals", words: split(ANIMALS) },
	food: { name: "Food", words: split(FOOD) },
	actions: { name: "Actions", words: split(ACTIONS) },
};

export const WORD_LISTS: Record<string, { name: string; words: string[] }> = {
	...LISTS,
	mix: {
		name: "Random mix",
		words: Object.values(LISTS).flatMap((l) => l.words),
	},
};

export const WORD_LIST_SUMMARY = Object.entries(WORD_LISTS).map(([id, l]) => ({
	id,
	name: l.name,
}));
