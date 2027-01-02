// SPDX-License-Identifier: MIT
pragma solidity ^0.9.0;

/// @notice Standalone fallback mirroring PlucoStorefront's voucher/domain,
/// signature, expiry, buyer and fee-split behaviour for SDK CI without a
/// pluco-core checkout. When the core artifact exists the suite deploys the
/// real PlucoStorefront instead. Constructor signature matches the real one
/// so the test deploys both the same way.
contract MockStorefront {
    struct Voucher {
        address creator;
        uint256 rangeStart;
        uint256 rangeEnd;
        uint256 price;
        uint64 expiresAt;
        uint256 nonce;
        address buyer;
    }

    struct Range {
        bytes32 voucherHash;
        address creator;
        address buyer;
        uint256 start;
        uint256 end;
        uint256 price;
        uint64 expiresAt;
    }

    bytes32 public constant VOUCHER_TYPEHASH = keccak256(
        "Voucher(address creator,uint256 rangeStart,uint256 rangeEnd,uint256 price,uint64 expiresAt,uint256 nonce,address buyer)"
    );
    bytes32 internal constant EIP712_DOMAIN_TYPEHASH =
        keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)");

    string public name;
    string public symbol;
    address public owner;
    address public voucherSigner;
    address public treasury;
    uint96 public feeBps;
    uint96 public royaltyBps;
    uint256 public rangeCount;
    uint256 public totalSupply;
    uint256 public maxSupply;
    uint256 public maxRangeSize;

    mapping(uint256 => Range) public ranges;
    mapping(bytes32 => uint256) public voucherRange;
    mapping(bytes32 => bool) public usedVouchers;
    mapping(bytes32 => bool) public invalidatedVouchers;
    mapping(uint256 => bool) public usedNonces;
    mapping(address => uint256) public credits;
    mapping(uint256 => uint256) public tokenRange;
    mapping(uint256 => address) public tokenCreator;
    mapping(uint256 => bool) public mintedToken;
    string internal _contractURI;
    mapping(uint256 => string) internal _tokenURIs;
    mapping(uint256 => address) internal _owners;
    mapping(address => uint256) internal _balances;
    mapping(uint256 => address) internal _approvals;
    mapping(address => mapping(address => bool)) internal _operatorApprovals;

    event RangeReserved(
        uint256 indexed rangeId,
        bytes32 indexed voucherHash,
        address indexed creator,
        address buyer,
        uint256 rangeStart,
        uint256 rangeEnd,
        uint256 price,
        uint64 expiresAt
    );
    event Mint(uint256 indexed tokenId, address indexed buyer, address indexed creator, uint256 price, uint256 fee);
    event VoucherRedeemed(
        bytes32 indexed voucherHash,
        uint256 indexed rangeId,
        uint256 indexed tokenId,
        address buyer,
        address creator,
        uint256 price,
        uint256 fee
    );
    event VoucherInvalidated(bytes32 indexed voucherHash);
    event VoucherSignerSet(address voucherSigner);
    event TreasurySet(address treasury);
    event FeeSet(uint96 feeBps);
    event RoyaltySet(uint96 royaltyBps);
    event Withdrawn(address indexed account, uint256 amount);
    event WithdrawnTo(address indexed account, address indexed recipient, uint256 amount);
    event ContractURIUpdated(string uri);

    constructor(
        string memory name_,
        string memory symbol_,
        address owner_,
        address voucherSigner_,
        address treasury_,
        uint96 feeBps_,
        uint96 royaltyBps_,
        uint256 maxSupply_,
        uint256 maxRangeSize_
    ) {
        require(bytes(name_).length > 0 && bytes(name_).length <= 128, "name length");
        require(bytes(symbol_).length > 0 && bytes(symbol_).length <= 32, "symbol length");
        require(maxRangeSize_ > 0 && maxRangeSize_ <= 1000, "range size cap");
        name = name_;
        symbol = symbol_;
        owner = owner_;
        voucherSigner = voucherSigner_;
        treasury = treasury_;
        feeBps = feeBps_;
        royaltyBps = royaltyBps_;
        maxSupply = maxSupply_;
        maxRangeSize = maxRangeSize_;
    }

    function hashVoucher(Voucher calldata voucher) public pure returns (bytes32) {
        return keccak256(
            abi.encode(
                VOUCHER_TYPEHASH,
                voucher.creator,
                voucher.rangeStart,
                voucher.rangeEnd,
                voucher.price,
                voucher.expiresAt,
                voucher.nonce,
                voucher.buyer
            )
        );
    }

    function domainSeparator() external view returns (bytes32) {
        return keccak256(
            abi.encode(
                EIP712_DOMAIN_TYPEHASH,
                keccak256(bytes("PLUCOStorefront")),
                keccak256(bytes("1")),
                block.chainid,
                address(this)
            )
        );
    }

    function reserve(Voucher calldata voucher, bytes calldata signature) external returns (uint256 rangeId) {
        bytes32 voucherHash = hashVoucher(voucher);
        require(block.timestamp <= voucher.expiresAt, "expired");
        require(!invalidatedVouchers[voucherHash], "invalidated");
        require(!usedVouchers[voucherHash], "used");
        require(!usedNonces[voucher.nonce], "nonce");
        require(_recover(voucherHash, signature) == voucherSigner, "signer");
        require(voucher.creator != address(0), "creator");
        require(voucher.price > 0, "price");
        require(voucher.rangeStart > 0 && voucher.rangeEnd >= voucher.rangeStart, "range");
        require(voucher.rangeEnd <= maxSupply, "cap");
        require(voucher.rangeEnd - voucher.rangeStart + 1 <= maxRangeSize, "range size");
        for (uint256 id = voucher.rangeStart; id <= voucher.rangeEnd; ++id) {
            require(tokenRange[id] == 0, "overlap");
        }
        rangeId = ++rangeCount;
        ranges[rangeId] = Range({
            voucherHash: voucherHash,
            creator: voucher.creator,
            buyer: voucher.buyer,
            start: voucher.rangeStart,
            end: voucher.rangeEnd,
            price: voucher.price,
            expiresAt: voucher.expiresAt
        });
        voucherRange[voucherHash] = rangeId;
        usedVouchers[voucherHash] = true;
        usedNonces[voucher.nonce] = true;
        for (uint256 id = voucher.rangeStart; id <= voucher.rangeEnd; ++id) {
            tokenRange[id] = rangeId;
        }
        emit RangeReserved(rangeId, voucherHash, voucher.creator, voucher.buyer, voucher.rangeStart, voucher.rangeEnd, voucher.price, voucher.expiresAt);
    }

    function mintOnPurchase(uint256 rangeId, uint256 tokenId, string calldata tokenURI_) external payable returns (uint256) {
        Range storage range = ranges[rangeId];
        require(range.voucherHash != bytes32(0), "no range");
        require(!invalidatedVouchers[range.voucherHash], "invalidated");
        require(block.timestamp <= range.expiresAt, "expired");
        require(range.buyer == address(0) || msg.sender == range.buyer, "buyer");
        require(tokenId >= range.start && tokenId <= range.end, "range");
        require(!mintedToken[tokenId], "minted");
        require(msg.value == range.price, "value");
        require(bytes(tokenURI_).length > 0 && bytes(tokenURI_).length <= 512, "uri length");
        mintedToken[tokenId] = true;
        _owners[tokenId] = msg.sender;
        _balances[msg.sender] += 1;
        tokenCreator[tokenId] = range.creator;
        _tokenURIs[tokenId] = tokenURI_;
        uint256 fee = (range.price * feeBps) / 10_000;
        credits[treasury] += fee;
        credits[range.creator] += range.price - fee;
        ++totalSupply;
        emit Mint(tokenId, msg.sender, range.creator, range.price, fee);
        emit VoucherRedeemed(range.voucherHash, rangeId, tokenId, msg.sender, range.creator, range.price, fee);
    }

    function invalidateVouchers(bytes32[] calldata voucherHashes) external {
        require(msg.sender == owner, "owner");
        require(voucherHashes.length <= 256, "batch too large");
        for (uint256 i = 0; i < voucherHashes.length; ++i) {
            invalidatedVouchers[voucherHashes[i]] = true;
            emit VoucherInvalidated(voucherHashes[i]);
        }
    }

    function withdraw() external {
        uint256 amount = _withdrawCredits(payable(msg.sender));
        emit Withdrawn(msg.sender, amount);
    }

    function withdrawTo(address payable recipient) external {
        require(recipient != address(0), "zero recipient");
        uint256 amount = _withdrawCredits(recipient);
        emit WithdrawnTo(msg.sender, recipient, amount);
    }

    function _withdrawCredits(address payable recipient) internal returns (uint256 amount) {
        amount = credits[msg.sender];
        require(amount > 0, "empty");
        credits[msg.sender] = 0;
        (bool ok, ) = recipient.call{value: amount}("");
        require(ok, "transfer");
    }

    function royaltyInfo(uint256 tokenId, uint256 salePrice) external view returns (address receiver, uint256 royaltyAmount) {
        if (!mintedToken[tokenId]) return (address(0), 0);
        receiver = tokenCreator[tokenId];
        if (receiver == address(0)) receiver = owner;
        royaltyAmount = (salePrice * royaltyBps) / 10_000;
    }

    function _recover(bytes32 voucherHash, bytes calldata signature) internal view returns (address) {
        bytes32 digest = keccak256(abi.encodePacked("\x19\x01", this.domainSeparator(), voucherHash));
        if (signature.length == 65) {
            bytes32 r = bytes32(signature[0:32]);
            bytes32 s_ = bytes32(signature[32:64]);
            uint8 v = uint8(signature[64]);
            return ecrecover(digest, v, r, s_);
        }
        if (signature.length == 64) {
            bytes32 r = bytes32(signature[0:32]);
            bytes32 vs = bytes32(signature[32:64]);
            uint8 v = uint8(uint256(vs) >> 255) + 27;
            bytes32 s_ = bytes32(uint256(vs) & ((uint256(1) << 255) - 1));
            return ecrecover(digest, v, r, s_);
        }
        return address(0);
    }

    function tokenURI(uint256 tokenId) external view returns (string memory) {
        require(mintedToken[tokenId], "nonexistent token");
        return _tokenURIs[tokenId];
    }

    function balanceOf(address owner_) external view returns (uint256) {
        require(owner_ != address(0), "zero owner");
        return _balances[owner_];
    }

    function ownerOf(uint256 tokenId) external view returns (address) {
        address tokenOwner = _owners[tokenId];
        require(tokenOwner != address(0), "nonexistent token");
        return tokenOwner;
    }

    function getApproved(uint256 tokenId) external view returns (address) {
        require(mintedToken[tokenId], "nonexistent token");
        return _approvals[tokenId];
    }

    function isApprovedForAll(address owner_, address operator) external view returns (bool) {
        return _operatorApprovals[owner_][operator];
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == 0x01ffc9a7 || interfaceId == 0x80ac58cd || interfaceId == 0x5b5e139f
            || interfaceId == 0x2a55205a || interfaceId == 0x49064906;
    }

    function eip712Domain()
        external
        view
        returns (
            bytes1 fields,
            string memory name_,
            string memory version,
            uint256 chainId,
            address verifyingContract,
            bytes32 salt,
            uint256[] memory extensions
        )
    {
        return (bytes1(0x0f), "PLUCOStorefront", "1", block.chainid, address(this), bytes32(0), new uint256[](0));
    }

    function renounceOwnership() external pure {
        revert("renounce disabled");
    }

    function setVoucherSigner(address voucherSigner_) external {
        require(msg.sender == owner, "owner");
        require(voucherSigner_ != address(0), "zero");
        voucherSigner = voucherSigner_;
        emit VoucherSignerSet(voucherSigner_);
    }

    function setTreasury(address treasury_) external {
        require(msg.sender == owner, "owner");
        require(treasury_ != address(0), "zero");
        treasury = treasury_;
        emit TreasurySet(treasury_);
    }

    function setFeeBps(uint96 feeBps_) external {
        require(msg.sender == owner, "owner");
        require(feeBps_ <= 1_000, "fee too high");
        feeBps = feeBps_;
        emit FeeSet(feeBps_);
    }

    function setRoyaltyBps(uint96 royaltyBps_) external {
        require(msg.sender == owner, "owner");
        require(royaltyBps_ <= 2_000, "royalty too high");
        royaltyBps = royaltyBps_;
        emit RoyaltySet(royaltyBps_);
    }

    function contractURI() external view returns (string memory) {
        return _contractURI;
    }

    function setContractURI(string calldata uri) external {
        require(msg.sender == owner, "owner");
        require(bytes(uri).length <= 512, "contract uri too long");
        _contractURI = uri;
        emit ContractURIUpdated(uri);
    }

}
