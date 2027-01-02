# Invento — Requirements

## MVP

### Authentication

- User registration/login
- Authentication
- User identity
- Business membership
- Basic roles

### Business

- Create business/shop
- Update business profile
- Configure member access to purchase prices

### Products

- Create product
- Update product
- Deactivate product
- Search product
- Optional product category and category filtering
- Optional product subcategory within a category, with filtering (mobile; import on web)
- Purchase prices hidden on each phone until switched on there with the phone's lock
- SKU
- Barcode
- Unit
- Purchase price
- Selling price
- Minimum stock

### Inventory

- Opening stock
- Purchase stock
- Sale stock reduction
- Stock adjustment
- Damage
- Expiry
- Returns
- Current stock
- Stock history

### Aluminium

- Finishes (Silver, Color, …), each with its own rate and kg stock
- Sections per finish, each with a full length, stocked in pieces and cut feet
- Bills: one weight and amount per finish; its sections are only named, with pieces and/or feet
- Purchases can list each bundle with its weight and sections; the bundles add up to the line
- Kg account per finish for a period
- Own imports on the web: sections, purchases and sales
- Excel import templates with each column's rule as a comment on its heading

### Suppliers

- CRUD
- Purchase history

### Customers

- CRUD
- Sales history

### Purchases

- Create purchase
- Purchase items
- Supplier
- Invoice number
- Purchase date
- Purchase history

### Sales

- Create sale
- Sale items
- Customer
- Payment method
- Sales history

### Dashboard

- Today's sales
- Today's purchases
- Product count
- Low-stock products
- Recent transactions

## AI V1

- Bill image upload
- Document/image processing
- Structured item extraction
- Product matching
- Confidence
- Review/edit screen
- User confirmation
- Confirmed transaction creation

## Later

- Handwriting optimization
- Hindi/Hinglish support improvements
- Voice input
- Product aliases
- Low-stock recommendations
- Purchase recommendations
- Margin analysis
- Sales insights
- Business intelligence

## Out of Scope for Initial MVP

- Full accounting
- Full GST accounting
- Payroll
- Full ERP
- Complex warehouse management
- Multi-country tax support
- Custom ML training
- Autonomous inventory changes
