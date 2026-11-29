
require("dotenv").config();

const express = require("express");
const path = require("path");
const basicAuth = require("express-basic-auth");
const { Pool } = require("pg");

const app = express();
const PORT = process.env.PORT || 3000;

if (
    !process.env.ADMIN_USER ||
    !process.env.ADMIN_PASSWORD ||
    !process.env.DATABASE_URL
) {
    console.error("Missing environment variables in .env");
    process.exit(1);
}

const pool = new Pool({
    connectionString: process.env.DATABASE_URL,
    ssl: {
        rejectUnauthorized: false
    }
});

pool.on("error", (error) => {
    console.error("Unexpected database error:", error.message);
});

app.use(express.json({ limit: "100kb" }));

const adminAuth = basicAuth({
    users: {
        [process.env.ADMIN_USER]: process.env.ADMIN_PASSWORD
    },
    challenge: true,
    realm: "GAME HUB Admin"
});

// Block private files
app.use((req, res, next) => {
    const blockedFiles = [
        "/.env",
        "/stats.json",
        "/games.json",
        "/games-backup.json",
        "/server.js",
        "/server-backup.js",
        "/test-db.js",
        "/package.json",
        "/package-lock.json"
    ];

    if (
        blockedFiles.includes(req.path) ||
        req.path.startsWith("/node_modules/") ||
        req.path.startsWith("/.git/")
    ) {
        return res.sendStatus(404);
    }

    next();
});

// Protected admin page
app.get("/admin.html", adminAuth, (req, res) => {
    res.sendFile(path.join(__dirname, "admin.html"));
});

// Database health check
app.get("/api/health", async (req, res) => {
    try {
        await pool.query("SELECT 1");
        res.json({ success: true, database: "connected" });
    } catch (error) {
        console.error("Health check error:", error.message);
        res.status(500).json({ success: false, database: "disconnected" });
    }
});

// Get statistics
app.get("/api/stats", adminAuth, async (req, res) => {
    try {
        res.set("Cache-Control", "no-store");

        const result = await pool.query(`
            SELECT
                visitors,
                clicks,
                impressions,
                shortlink_earnings AS "shortlinkEarnings",
                ad_earnings AS "adEarnings"
            FROM site_stats
            WHERE id = 1
        `);

        if (result.rows.length === 0) {
            return res.status(500).json({
                error: "Statistics record not found"
            });
        }

        res.json(result.rows[0]);
    } catch (error) {
        console.error("Statistics error:", error.message);
        res.status(500).json({ error: "Could not load statistics" });
    }
});

// Get all games
app.get("/api/games", async (req, res) => {
    try {
        const result = await pool.query(`
            SELECT id, name, image, category, link
            FROM games
            ORDER BY sort_order ASC NULLS LAST, id ASC
        `);

        res.json(result.rows);
    } catch (error) {
        console.error("Load games error:", error.message);
        res.status(500).json({ error: "Could not load games" });
    }
});

// Add a new game
app.post("/api/games", adminAuth, async (req, res) => {
    try {
        const { id, name, image, category, link } = req.body;

        if (
            typeof id !== "string" ||
            !/^[a-zA-Z0-9_-]+$/.test(id) ||
            typeof name !== "string" ||
            !name.trim() ||
            typeof image !== "string" ||
            !image.trim()
        ) {
            return res.status(400).json({
                error: "Please enter valid game information"
            });
        }

        if (!["action", "racing", "horror"].includes(category)) {
            return res.status(400).json({
                error: "Invalid category"
            });
        }

        if (
            link !== undefined &&
            link !== "" &&
            (
                typeof link !== "string" ||
                !/^https?:\/\//i.test(link.trim())
            )
        ) {
            return res.status(400).json({
                error: "Invalid game link"
            });
        }

        const nextOrder = await pool.query(`
            SELECT COALESCE(MAX(sort_order), 0) + 1 AS next_order
            FROM games
        `);

        const result = await pool.query(`
            INSERT INTO games (id, name, image, category, link, sort_order)
            VALUES ($1, $2, $3, $4, $5, $6)
            RETURNING id, name, image, category, link
        `, [
            id.trim(),
            name.trim(),
            image.trim(),
            category,
            link ? link.trim() : "",
            nextOrder.rows[0].next_order
        ]);

        res.status(201).json({
            success: true,
            game: result.rows[0]
        });

    } catch (error) {
        if (error.code === "23505") {
            return res.status(409).json({
                error: "This game already exists"
            });
        }

        console.error("Add game error:", error.message);
        res.status(500).json({ error: "Could not save game" });
    }
});

// Update an existing game
app.put("/api/games/:id", adminAuth, async (req, res) => {
    try {
        const { name, image, category, link } = req.body;

        if (
            typeof name !== "string" ||
            !name.trim() ||
            typeof image !== "string" ||
            !image.trim()
        ) {
            return res.status(400).json({
                error: "Please fill in all required fields"
            });
        }

        if (!["action", "racing", "horror"].includes(category)) {
            return res.status(400).json({
                error: "Invalid category"
            });
        }

        if (
            link !== undefined &&
            link !== "" &&
            (
                typeof link !== "string" ||
                !/^https?:\/\//i.test(link.trim())
            )
        ) {
            return res.status(400).json({
                error: "Invalid game link"
            });
        }

        const result = await pool.query(`
            UPDATE games
            SET name = $1,
                image = $2,
                category = $3,
                link = $4
            WHERE id = $5
            RETURNING id, name, image, category, link
        `, [
            name.trim(),
            image.trim(),
            category,
            link ? link.trim() : "",
            req.params.id
        ]);

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: "Game not found"
            });
        }

        res.json({
            success: true,
            game: result.rows[0]
        });

    } catch (error) {
        console.error("Update game error:", error.message);
        res.status(500).json({ error: "Could not update game" });
    }
});

// Delete a game
app.delete("/api/games/:id", adminAuth, async (req, res) => {
    try {
        const result = await pool.query(
            "DELETE FROM games WHERE id = $1 RETURNING id",
            [req.params.id]
        );

        if (result.rows.length === 0) {
            return res.status(404).json({
                error: "Game not found"
            });
        }

        res.json({ success: true });

    } catch (error) {
        console.error("Delete game error:", error.message);
        res.status(500).json({ error: "Could not delete game" });
    }
});

// Count a visit
app.post("/api/visit", async (req, res) => {
    try {
        await pool.query(`
            INSERT INTO site_stats (id, visitors)
            VALUES (1, 1)
            ON CONFLICT (id)
            DO UPDATE SET visitors = site_stats.visitors + 1
        `);

        res.json({ success: true });
    } catch (error) {
        console.error("Visit counter error:", error.message);
        res.status(500).json({ error: "Could not save visit" });
    }
});

// Count a click
app.post("/api/click", async (req, res) => {
    try {
        await pool.query(`
            INSERT INTO site_stats (id, clicks)
            VALUES (1, 1)
            ON CONFLICT (id)
            DO UPDATE SET clicks = site_stats.clicks + 1
        `);

        res.json({ success: true });
    } catch (error) {
        console.error("Click counter error:", error.message);
        res.status(500).json({ error: "Could not save click" });
    }
});

// Serve public website files
app.use(express.static(__dirname, {
    dotfiles: "deny"
}));

app.listen(PORT, () => {
    console.log(`GAME HUB is running at http://localhost:${PORT}`);
});
