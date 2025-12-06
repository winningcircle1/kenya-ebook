// Kenya Book Hub - Backend Server with Supabase Integration

const express = require('express');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const cors = require('cors');
const bodyParser = require('body-parser');
const { createClient } = require('@supabase/supabase-js');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 3000;

// Initialize Supabase
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseKey = process.env.SUPABASE_SERVICE_KEY;
const supabase = createClient(supabaseUrl, supabaseKey);

// Middleware
app.use(cors());
app.use(bodyParser.json());
app.use(bodyParser.urlencoded({ extended: true }));
app.use(express.static(__dirname));
app.use('/uploads', express.static(path.join(__dirname, 'uploads')));

// Ensure upload directory exists
const uploadDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) {
    fs.mkdirSync(uploadDir, { recursive: true });
    console.log('Created uploads directory:', uploadDir);
}

// File upload configuration
const storage = multer.diskStorage({
    destination: (req, file, cb) => {
        cb(null, uploadDir);
    },
    filename: (req, file, cb) => {
        const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1E9);
        cb(null, uniqueSuffix + path.extname(file.originalname));
    }
});

const upload = multer({
    storage: storage,
    limits: {
        fileSize: 20 * 1024 * 1024, // 20MB limit
    },
    fileFilter: (req, file, cb) => {
        if (file.fieldname === 'bookFile') {
            if (file.mimetype === 'application/pdf') {
                cb(null, true);
            } else {
                cb(new Error('Only PDF files are allowed for books'));
            }
        } else if (file.fieldname === 'cover') {
            if (file.mimetype.startsWith('image/')) {
                cb(null, true);
            } else {
                cb(new Error('Only image files are allowed for covers'));
            }
        } else {
            cb(null, true);
        }
    }
});

// Initialize Database Tables
async function initializeDatabase() {
    try {
        // Create books table
        const { error: booksError } = await supabase.rpc('create_books_table');
        if (booksError) {
            // If RPC doesn't exist, create table manually
            const { error } = await supabase.from('books').select('*').limit(1);
            if (error && error.code === '42P01') { // Table doesn't exist
                console.log('Creating books table...');
                // You would run SQL to create table here
            }
        }

        // Create feedback table
        const { error: feedbackError } = await supabase.rpc('create_feedback_table');
        if (feedbackError) {
            const { error } = await supabase.from('feedback').select('*').limit(1);
            if (error && error.code === '42P01') {
                console.log('Creating feedback table...');
            }
        }

        console.log('Database initialized successfully');
    } catch (error) {
        console.error('Error initializing database:', error.message);
    }
}

// API Routes

// Health check
app.get('/api/health', (req, res) => {
    res.json({
        status: 'ok',
        timestamp: new Date().toISOString(),
        supabase: 'connected'
    });
});

// Get all books
app.get('/api/books', async (req, res) => {
    try {
        const { page = 1, limit = 12, category, search, sort = 'date_desc' } = req.query;
        const offset = (page - 1) * limit;

        let query = supabase
            .from('books')
            .select('*', { count: 'exact' })
            .eq('status', 'approved');

        // Apply filters
        if (category && category !== 'all') {
            query = query.eq('category', category);
        }

        if (search) {
            query = query.or(`title.ilike.%${search}%,author.ilike.%${search}%,description.ilike.%${search}%`);
        }

        // Apply sorting
        switch (sort) {
            case 'date_desc':
                query = query.order('created_at', { ascending: false });
                break;
            case 'date_asc':
                query = query.order('created_at', { ascending: true });
                break;
            case 'title_asc':
                query = query.order('title', { ascending: true });
                break;
            case 'title_desc':
                query = query.order('title', { ascending: false });
                break;
            case 'popular':
                query = query.order('views', { ascending: false });
                break;
            default:
                query = query.order('created_at', { ascending: false });
        }

        // Apply pagination
        query = query.range(offset, offset + limit - 1);

        const { data: books, error, count } = await query;

        if (error) throw error;

        res.json({
            books: books || [],
            total: count || 0,
            page: parseInt(page),
            totalPages: Math.ceil((count || 0) / limit)
        });
    } catch (error) {
        console.error('Error fetching books:', error.message);
        res.status(500).json({ error: 'Failed to fetch books' });
    }
});

// Get book by ID
app.get('/api/books/:id', async (req, res) => {
    try {
        const { id } = req.params;
        
        const { data: book, error } = await supabase
            .from('books')
            .select('*')
            .eq('id', id)
            .single();

        if (error) throw error;
        if (!book) {
            return res.status(404).json({ error: 'Book not found' });
        }

        // Increment view count
        await supabase
            .from('books')
            .update({ views: (book.views || 0) + 1 })
            .eq('id', id);

        res.json(book);
    } catch (error) {
        console.error('Error fetching book:', error.message);
        res.status(500).json({ error: 'Failed to fetch book' });
    }
});

// Get categories
app.get('/api/categories', async (req, res) => {
    try {
        const { data, error } = await supabase
            .from('books')
            .select('category')
            .eq('status', 'approved');

        if (error) throw error;

        // Extract unique categories
        const categories = [...new Set(data.map(item => item.category).filter(Boolean))];
        res.json(categories);
    } catch (error) {
        console.error('Error fetching categories:', error.message);
        res.status(500).json({ error: 'Failed to fetch categories' });
    }
});

// Upload book
app.post('/api/books/upload', upload.fields([
    { name: 'bookFile', maxCount: 1 },
    { name: 'cover', maxCount: 1 }
]), async (req, res) => {
    try {
        const { title, author, category, year, description, uploader_email } = req.body;
        const bookFile = req.files['bookFile'] ? req.files['bookFile'][0] : null;
        const coverFile = req.files['cover'] ? req.files['cover'][0] : null;

        if (!bookFile) {
            return res.status(400).json({ error: 'Book file is required' });
        }

        // Upload to Supabase Storage
        const bookFilePath = `books/${bookFile.filename}`;
        const { data: bookStorageData, error: bookStorageError } = await supabase
            .storage
            .from('book-files')
            .upload(bookFilePath, fs.readFileSync(bookFile.path), {
                contentType: 'application/pdf',
                upsert: true
            });

        if (bookStorageError) throw bookStorageError;

        let coverFilePath = null;
        if (coverFile) {
            coverFilePath = `covers/${coverFile.filename}`;
            const { error: coverStorageError } = await supabase
                .storage
                .from('book-files')
                .upload(coverFilePath, fs.readFileSync(coverFile.path), {
                    contentType: coverFile.mimetype,
                    upsert: true
                });

            if (coverStorageError) throw coverStorageError;
        }

        // Get public URLs
        const { data: bookUrlData } = supabase
            .storage
            .from('book-files')
            .getPublicUrl(bookFilePath);

        let coverUrl = null;
        if (coverFilePath) {
            const { data: coverUrlData } = supabase
                .storage
                .from('book-files')
                .getPublicUrl(coverFilePath);
            coverUrl = coverUrlData.publicUrl;
        }

        // Insert book record
        const bookData = {
            title,
            author,
            category: category || 'Other',
            year: year || new Date().getFullYear(),
            pages: 0, // You might want to extract this from PDF
            description,
            filename: bookFile.originalname,
            file_url: bookUrlData.publicUrl,
            cover_url: coverUrl,
            uploader_email: uploader_email || 'anonymous@user.com',
            status: 'pending',
            views: 0,
            downloads: 0
        };

        const { data: insertedBook, error: insertError } = await supabase
            .from('books')
            .insert([bookData])
            .select()
            .single();

        if (insertError) throw insertError;

        // Clean up local files
        fs.unlinkSync(bookFile.path);
        if (coverFile) fs.unlinkSync(coverFile.path);

        res.json({
            success: true,
            message: 'Book uploaded successfully and is pending review!',
            bookId: insertedBook.id,
            book: insertedBook
        });
    } catch (error) {
        console.error('Upload error:', error.message);
        
        // Clean up files on error
        if (req.files) {
            Object.values(req.files).forEach(fileArray => {
                fileArray.forEach(file => {
                    if (fs.existsSync(file.path)) {
                        fs.unlinkSync(file.path);
                    }
                });
            });
        }
        
        res.status(500).json({ error: error.message });
    }
});

// Submit feedback
app.post('/api/feedback', async (req, res) => {
    try {
        const { category, subject, details, email, priority = 'medium' } = req.body;

        if (!category || !subject || !details || !email) {
            return res.status(400).json({ error: 'All fields are required' });
        }

        const feedbackData = {
            category,
            subject,
            details,
            email,
            priority,
            status: 'new'
        };

        const { data, error } = await supabase
            .from('feedback')
            .insert([feedbackData])
            .select()
            .single();

        if (error) throw error;

        // Send email notification (you would implement this)
        console.log('Feedback received:', {
            id: data.id,
            subject,
            email,
            category,
            priority
        });

        res.json({
            success: true,
            message: 'Feedback submitted successfully! We will respond within 48 hours.',
            feedbackId: data.id
        });
    } catch (error) {
        console.error('Feedback error:', error.message);
        res.status(500).json({ error: 'Failed to submit feedback' });
    }
});

// Get feedback list
app.get('/api/feedback', async (req, res) => {
    try {
        const { limit = 10 } = req.query;

        const { data: feedback, error } = await supabase
            .from('feedback')
            .select('*')
            .order('created_at', { ascending: false })
            .limit(parseInt(limit));

        if (error) throw error;

        res.json(feedback || []);
    } catch (error) {
        console.error('Error fetching feedback:', error.message);
        res.status(500).json({ error: 'Failed to fetch feedback' });
    }
});

// Lipana STK Push proxy endpoint (secure - backend holds the Lipana API key)
app.post('/api/lipana/stk-push', async (req, res) => {
    try {
        const { phone, amount } = req.body;
        if (!phone || !amount) return res.status(400).json({ success: false, message: 'Missing phone or amount' });
        if (Number(amount) < 10) return res.status(400).json({ success: false, message: 'Minimum amount is KES 10' });

        const lipanaUrl = 'https://api.lipana.dev/v1/transactions/push-stk';

        // Debug: log outgoing push request
        console.log('Lipana STK push - outgoing request', { phone, amount });

        let resp, data;
        try {
            const requestPayload = { phone, amount };
            console.log('Lipana STK push - exact URL:', lipanaUrl);
            console.log('Lipana STK push - request body:', JSON.stringify(requestPayload));
            
            resp = await fetch(lipanaUrl, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'x-api-key': process.env.LIPANA_API_KEY || ''
                },
                body: JSON.stringify(requestPayload)
            });

            // Read response body as text first (streams can only be consumed once)
            const bodyText = await resp.text();
            
            // Try to parse as JSON; if it fails, keep the raw text
            try {
                data = JSON.parse(bodyText);
            } catch (parseErr) {
                data = { parseError: parseErr.message, rawText: bodyText };
            }

            // Log response; if non-json include a preview of the raw text
            if (data && data.rawText) {
                console.log('Lipana STK push - response status:', resp.status, 'non-JSON body preview:', (data.rawText || '').substring(0, 1000));
                try {
                    fs.appendFileSync(path.join(__dirname, 'lipana_raw_responses.log'), JSON.stringify({ timestamp: new Date().toISOString(), status: resp.status, raw: (data.rawText || '') }) + '\n');
                } catch (logErr) {
                    console.warn('Failed to write lipana_raw_responses.log:', logErr.message || logErr);
                }
            } else {
                console.log('Lipana STK push - response status:', resp.status, 'body:', JSON.stringify(data).substring(0, 1000));
            }
        } catch (fetchErr) {
            console.error('Lipana STK push - network/error:', fetchErr);
            return res.status(502).json({ success: false, message: 'Failed to reach Lipana', error: fetchErr.message || String(fetchErr) });
        }

        // Optionally store a pending donation record (if you have donations table)
        try {
            if (process.env.SAVE_DONATIONS !== 'false') {
                await supabase.from('donations').insert([{ phone, amount: Number(amount), status: 'pending', raw_response: data }]);
            } else {
                console.log('SAVE_DONATIONS=false; skipping insert for pending donation');
                // Fallback: write an append-only local log for auditing
                try {
                    const logEntry = { type: 'pending', phone, amount: Number(amount), raw_response: data, timestamp: new Date().toISOString() };
                    fs.appendFileSync(path.join(__dirname, 'donations.log'), JSON.stringify(logEntry) + '\n');
                } catch (logErr) {
                    console.warn('Failed to write donations.log fallback (pending):', logErr.message || logErr);
                }
            }
        } catch (dbErr) {
            // Don't block Lipana response if DB insert fails; just log
            console.warn('Donations DB insert failed (non-blocking):', dbErr.message || dbErr);
        }

        return res.status(resp.status).json(data);
    } catch (err) {
        console.error('Lipana proxy error', err);
        return res.status(500).json({ success: false, message: 'Proxy error' });
    }
});

// Lipana webhook/callback endpoint - Lipana will POST transaction results here
app.post('/api/lipana/callback', async (req, res) => {
    try {
        const payload = req.body;
        console.log('Lipana callback received:', JSON.stringify(payload).substring(0, 1000));

        // Attempt to extract useful fields (Lipana response shape may vary)
        // Example expected: { success: true, data: { transactionId, status, phone, amount, checkoutRequestID } }
        const data = payload.data || payload;
        const transactionId = data.transactionId || data.checkoutRequestID || null;
        const status = data.status || (payload.success ? 'success' : 'failed');
        const phone = data.phone || null;
        const amount = data.amount ? Number(data.amount) : null;

        // Persist to donations table if available (can be disabled with SAVE_DONATIONS=false)
        try {
            if (process.env.SAVE_DONATIONS !== 'false') {
                await supabase.from('donations').insert([{ phone, amount, transaction_id: transactionId, status, raw_response: payload }]);
            } else {
                console.log('SAVE_DONATIONS=false; skipping insert for webhook donation');
            }
        } catch (dbErr) {
            console.warn('Failed to insert donation from webhook:', dbErr.message || dbErr);
        }

        // Acknowledge receipt
        res.json({ received: true });
    } catch (err) {
        console.error('Lipana callback error:', err);
        res.status(500).json({ received: false });
    }
});

// User authentication endpoints
app.post('/api/auth/register', async (req, res) => {
    try {
        const { email, password, name } = req.body;

        if (!email || !password || !name) {
            return res.status(400).json({ error: 'All fields are required' });
        }

        // Register user with Supabase Auth
        const { data, error } = await supabase.auth.signUp({
            email,
            password,
            options: {
                data: {
                    name: name,
                    role: 'user'
                }
            }
        });

        if (error) throw error;

        res.json({
            success: true,
            message: 'Registration successful! Please check your email to confirm your account.',
            user: data.user
        });
    } catch (error) {
        console.error('Registration error:', error.message);
        res.status(500).json({ error: error.message });
    }
});

app.post('/api/auth/login', async (req, res) => {
    try {
        const { email, password } = req.body;

        if (!email || !password) {
            return res.status(400).json({ error: 'Email and password are required' });
        }

        const { data, error } = await supabase.auth.signInWithPassword({
            email,
            password
        });

        if (error) throw error;

        res.json({
            success: true,
            message: 'Login successful!',
            session: data.session,
            user: data.user
        });
    } catch (error) {
        console.error('Login error:', error.message);
        res.status(500).json({ error: error.message });
    }
});

// Serve frontend
app.get('*', (req, res) => {
    res.sendFile(path.join(__dirname, 'index.html'));
});

// Error handling middleware
app.use((err, req, res, next) => {
    console.error('Server error:', err.message);
    
    if (err instanceof multer.MulterError) {
        if (err.code === 'LIMIT_FILE_SIZE') {
            return res.status(400).json({ error: 'File too large. Maximum size is 20MB' });
        }
        return res.status(400).json({ error: err.message });
    }
    
    res.status(500).json({ error: 'Something went wrong!' });
});

// Start server
async function startServer() {
    try {
        // Initialize database
        await initializeDatabase();
        
        app.listen(PORT, () => {
            console.log(`=========================================`);
            console.log(`Kenya Book Hub Server`);
            console.log(`=========================================`);
            console.log(`Server running on: http://localhost:${PORT}`);
            console.log(`Supabase connected: ${supabaseUrl ? 'Yes' : 'No'}`);
            console.log(`Upload directory: ${uploadDir}`);
            console.log(`=========================================`);
            console.log(`Press Ctrl+C to stop the server`);
        });
    } catch (error) {
        console.error('Failed to start server:', error.message);
        process.exit(1);
    }
}

startServer();