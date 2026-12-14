// Built-in word lists, each split into easy, medium and hard words.
// Each turn the drawer picks from one word of each difficulty; harder words score more.
// Hosts can add their own words on top, or use only theirs.
import type { Difficulty } from "../shared/protocol";

type Tiers = Record<Difficulty, string>;

const EVERYDAY: Tiers = {
	easy: `umbrella, toothbrush, ladder, bicycle, lamp, chair, sock, shoe, hat, kite,
	balloon, book, pencil, key, door, window, clock, cup, bed, ball, car, boat, house,
	tree, sun, moon, star, cloud, phone, glasses, spoon, fork, bucket, tent, crown, ring`,
	medium: `scissors, mirror, pillow, backpack, candle, guitar, camera, laptop, envelope,
	wallet, bridge, rocket, train, airplane, tractor, helmet, anchor, magnet, light bulb,
	toilet, bathtub, fridge, oven, teapot, sofa, stamp, calendar, headphones, keyboard,
	microscope, telescope, parachute, wheelbarrow, skateboard, hammock, mailbox,
	fire hydrant, traffic light, suitcase, fireworks`,
	hard: `chandelier, thermostat, escalator, wind chime, hourglass, sundial, compass,
	metronome, stethoscope, satellite dish, revolving door, vending machine, typewriter,
	accordion, periscope, lighthouse, password, traffic jam, power outage, shadow, echo,
	reflection, gravity, jet lag, recycling, wifi, homework, birthday, nightmare,
	vacation, deadline, seatbelt, carousel`,
};

const ANIMALS: Tiers = {
	easy: `cat, dog, fish, bird, cow, pig, duck, horse, sheep, mouse, snake, frog, bee,
	snail, turtle, rabbit, lion, elephant, giraffe, spider, butterfly, chicken, bear,
	monkey, whale, owl, ant`,
	medium: `penguin, octopus, kangaroo, zebra, tiger, eagle, parrot, flamingo, dolphin,
	shark, crab, jellyfish, crocodile, ladybug, goat, bat, camel, hedgehog, squirrel,
	fox, wolf, panda, koala, seal, starfish, peacock, sloth, llama, hippo, rhino, deer,
	swan, lobster, beaver, porcupine`,
	hard: `platypus, chameleon, armadillo, narwhal, anteater, axolotl, mole, otter,
	walrus, pelican, woodpecker, seahorse, stingray, scorpion, caterpillar, tadpole,
	mosquito, firefly, hermit crab, moose, yak, lemur, meerkat, ostrich, vulture,
	hummingbird, salamander, centipede, pufferfish, manatee`,
};

const FOOD: Tiers = {
	easy: `pizza, banana, apple, cake, egg, bread, cheese, carrot, ice cream, cookie,
	donut, cherry, grapes, corn, milk, lemon, strawberry, watermelon, candy, lollipop,
	hot dog, hamburger, popcorn, pear`,
	medium: `pineapple, broccoli, mushroom, potato, onion, sandwich, taco, sushi, noodles,
	cupcake, pancake, waffle, croissant, pretzel, avocado, coconut, peanut, chocolate,
	soup, salad, pie, honey, coffee, tea, juice, burrito, kebab, spaghetti,
	french fries, popsicle, cereal, toast, peas, birthday cake`,
	hard: `lasagna, dumpling, fondue, smoothie, omelette, garlic, ginger, cinnamon,
	artichoke, asparagus, pomegranate, kiwi, eggplant, cauliflower, meatball, pickle,
	nachos, gingerbread, cotton candy, fortune cookie, barbecue, picnic, leftovers,
	recipe, buffet, vegetarian, spicy, sourdough, marshmallow, caramel`,
};

const ACTIONS: Tiers = {
	easy: `swimming, sleeping, dancing, singing, running, jumping, reading, cooking,
	fishing, crying, laughing, waving, clapping, flying, eating, sitting, walking,
	kicking`,
	medium: `juggling, climbing, painting, skiing, surfing, sneezing, yawning, knitting,
	digging, skating, bowling, camping, gardening, sweeping, shouting, whistling, diving,
	hiking, typing, sewing, boxing, rowing, sledding, hugging, brushing teeth,
	tying shoes`,
	hard: `daydreaming, sleepwalking, procrastinating, hiccuping, eavesdropping,
	meditating, bargaining, apologizing, shrugging, tiptoeing, stretching, sunbathing,
	snorkeling, skydiving, hitchhiking, complaining, celebrating, forgetting, wishing,
	winking, blushing, sneaking, panicking, shivering, multitasking, ironing,
	moonwalking, tickling`,
};

export type WordList = { name: string; words: Record<Difficulty, string[]> };

const split = (s: string) =>
	s
		.split(",")
		.map((w) => w.trim())
		.filter(Boolean);

const make = (name: string, tiers: Tiers): WordList => ({
	name,
	words: {
		easy: split(tiers.easy),
		medium: split(tiers.medium),
		hard: split(tiers.hard),
	},
});

const LISTS = {
	everyday: make("Everyday things", EVERYDAY),
	animals: make("Animals", ANIMALS),
	food: make("Food", FOOD),
	actions: make("Actions", ACTIONS),
};

export const WORD_LISTS: Record<string, WordList> = {
	...LISTS,
	mix: {
		name: "Random mix",
		words: {
			easy: Object.values(LISTS).flatMap((l) => l.words.easy),
			medium: Object.values(LISTS).flatMap((l) => l.words.medium),
			hard: Object.values(LISTS).flatMap((l) => l.words.hard),
		},
	},
};

export const WORD_LIST_SUMMARY = Object.entries(WORD_LISTS).map(([id, l]) => ({
	id,
	name: l.name,
}));
