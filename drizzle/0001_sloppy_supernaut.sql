CREATE TABLE `payment_events` (
	`id` int AUTO_INCREMENT NOT NULL,
	`stripeEventId` varchar(128) NOT NULL,
	`eventType` varchar(80) NOT NULL,
	`reservationId` int,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `payment_events_id` PRIMARY KEY(`id`),
	CONSTRAINT `payment_events_stripeEventId_unique` UNIQUE(`stripeEventId`)
);
--> statement-breakpoint
CREATE TABLE `reservations` (
	`id` int AUTO_INCREMENT NOT NULL,
	`confirmationCode` varchar(16) NOT NULL,
	`restaurantId` int NOT NULL,
	`date` varchar(10) NOT NULL,
	`time` varchar(5) NOT NULL,
	`guests` int NOT NULL,
	`seating` enum('dining','counter','outdoor','private') NOT NULL,
	`roomNumber` varchar(24),
	`guestName` varchar(120) NOT NULL,
	`email` varchar(320) NOT NULL,
	`phone` varchar(40) NOT NULL,
	`notes` text,
	`status` enum('confirmed','cancelled','pending_payment') NOT NULL DEFAULT 'confirmed',
	`paymentStatus` enum('not_required','unavailable','pending','paid','failed') NOT NULL DEFAULT 'not_required',
	`stripeSessionId` varchar(128),
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	`cancelledAt` timestamp,
	CONSTRAINT `reservations_id` PRIMARY KEY(`id`),
	CONSTRAINT `reservations_confirmationCode_unique` UNIQUE(`confirmationCode`)
);
--> statement-breakpoint
CREATE TABLE `restaurants` (
	`id` int AUTO_INCREMENT NOT NULL,
	`slug` varchar(48) NOT NULL,
	`name` varchar(120) NOT NULL,
	`cuisine` varchar(120) NOT NULL,
	`description` text NOT NULL,
	`neighborhood` varchar(120) NOT NULL,
	`hours` varchar(120) NOT NULL,
	`accent` varchar(24) NOT NULL,
	`sortOrder` int NOT NULL DEFAULT 0,
	`createdAt` timestamp NOT NULL DEFAULT (now()),
	CONSTRAINT `restaurants_id` PRIMARY KEY(`id`),
	CONSTRAINT `restaurants_slug_unique` UNIQUE(`slug`)
);
